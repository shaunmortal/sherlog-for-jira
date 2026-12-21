// The deploy guard (src/deploy-guard.js, the manifests' sherlog-deploy-guard web trigger): a deploy pipeline asks
// Sherlog before it deploys a service, and is held (409) while an open incident names that service as its root cause
// and Sherlog's fix check has not cleared it, nor anyone signed off. Forge's storage and Jira are the small fakes of
// test/forge-fakes.js (as in intake.test.js); a request is shaped as Forge's web trigger events reference gives it.
// Every answer is one of the manifest's static outputs, by key.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Filter, FilterConditions, Sort, WhereConditions, entityStore, mypermissions, route, setIn } from './forge-fakes.js';
import { INTAKE_PER_HOUR } from '../src/limits.js';

const store = new Map();
const secrets = new Map();
const defs = {};
const broken = new Set(); // storage keys whose read fails
let admin = true;
let jira;
let urlOf = async (key) => `https://8f2c1a9e-0000-4000-8000-000000000001.hello.atlassian-dev.net/x1/${key}-a1b2c3`;
let secretRead = async (k) => secrets.get(k);
const entities = entityStore(store);

mock.module('@forge/kvs', { namedExports: {
  kvs: { get: async (k) => { if (broken.has(k)) throw new Error('storage is down'); return structuredClone(store.get(k)); },
    set: setIn(store), delete: async (k) => { store.delete(k); }, ...entities,
    batchGet: async (items) => {
      if (broken.has('runs')) throw new Error('storage is down');
      const read = await entities.batchGet(items);
      // one run storage could not read, as Forge reports it: in failedKeys, the rest read
      const lost = (item) => broken.has(`unread:${item.key}`);
      return { successfulKeys: read.successfulKeys.filter((r) => !lost(r)), failedKeys: [...read.failedKeys, ...items.filter(lost).map(({ key }) => ({ key, error: { code: 'INTERNAL_ERROR' } }))] };
    },
    getSecret: (k) => secretRead(k), setSecret: async (k, v) => { secrets.set(k, v); } },
  WhereConditions, Filter, FilterConditions, Sort,
} });
mock.module('@forge/llm', { namedExports: { list: async () => null, chat: async () => { throw new Error('no model in tests'); } } });
mock.module('@forge/events', { namedExports: { Queue: class { async push() {} }, InvocationError: class {}, InvocationErrorCode: {} } });
mock.module('@forge/resolver', { defaultExport: class { define(name, fn) { defs[name] = fn; } getDefinitions() { return defs; } } });
mock.module('@forge/api', {
  defaultExport: {
    asUser: () => ({ requestJira: (p) => (String(p).startsWith('/rest/api/3/mypermissions?') && !String(p).includes('issueKey')
      ? ok({ permissions: { ADMINISTER: { havePermission: admin } } }) : mypermissions(p, new Set())) }),
    asApp: () => ({ requestJira: (p, o) => jira.answer(p, o) }),
  },
  namedExports: { route, fetch: async () => { throw new Error('no network in tests'); }, webTrigger: { getUrl: (key) => urlOf(key) } },
});

const index = await import('../src/index.js');
const { GUARD_KEY, GUARD_SECRET, MAX_GUARD_BYTES, OUT, holds, readRequest } = await import('../src/deploy-guard.js');
const { INTAKE_SECRET } = await import('../src/intake.js');
const ok = (body, status = 200) => ({ ok: status < 400, status, json: async () => structuredClone(body) });
const quiet = (t) => ({ log: t.mock.method(console, 'log', () => {}), error: t.mock.method(console, 'error', () => {}) });
const call = (name, payload = {}) => defs[name]({ payload, context: { cloudId: 'c1' } });
const said = (mocked) => mocked.mock.calls.map((c) => c.arguments.map(String).join(' '));

const SECRET = 'a-made-up-secret-for-the-deploy-guard-tests'; // never a real one
const USAGE = 'deploy-guard:usage';
/** A web trigger request as Forge hands it to the function. */
const request = (body, { auth = `Bearer ${SECRET}`, method = 'POST', headers } = {}) => ({
  method, path: '/x1/abc', userPath: '', queryParameters: {},
  headers: headers ?? { 'content-type': ['application/json'], ...(auth === null ? {} : { authorization: [auth] }) },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const ask = (body, options) => index.deployGuard(request(body, options), { installContext: 'ari:cloud:jira::site/c1' });
const outcome = async (body, options) => (await ask(body, options)).outputKey;

/** Jira's bulk fetch of work items, as the app: each key's status category ('new', 'indeterminate' or 'done'; or
    NO_STATUS, NO_CATEGORY or NO_FIELDS for a work item answered without them), and an issueErrors entry for a key it
    does not know; every request noted. `fails` answers that status instead, and `bare` leaves out the list of issues. */
function fakeJira() {
  const seen = [];
  const statusOf = {};
  const state = { fails: null, bare: false };
  const answer = async (path, opts = {}) => {
    const p = String(path);
    seen.push({ method: opts.method ?? 'GET', path: p, headers: opts.headers, body: opts.body && JSON.parse(opts.body) });
    if (p !== '/rest/api/3/issue/bulkfetch' || opts.method !== 'POST') return ok({}, 404);
    if (state.fails) return ok({ errorMessages: ['No.'] }, state.fails);
    const { issueIdsOrKeys } = JSON.parse(opts.body);
    if (issueIdsOrKeys.length > 100) return ok({ errorMessages: ['At most 100 work items.'] }, 400);
    const known = issueIdsOrKeys.filter((k) => k in statusOf);
    const SHAPES = { [NO_STATUS]: { fields: {} }, [NO_CATEGORY]: { fields: { status: { name: 'Status' } } }, [NO_FIELDS]: {} };
    const fields = (key) => SHAPES[statusOf[key]] ?? { fields: { status: { name: 'Status', statusCategory: { id: 2, key: statusOf[key] } } } };
    return ok({
      expand: 'schema,names',
      ...(state.bare ? {} : { issues: known.map((key, i) => ({ id: String(10000 + i), key, ...fields(key) })) }),
      issueErrors: issueIdsOrKeys.filter((k) => !(k in statusOf)).map((k) => ({ errorMessages: [`Issue does not exist or you do not have permission to see it: ${k}`] })),
    });
  };
  return { answer, seen, statusOf, state };
}

const [NO_STATUS, NO_CATEGORY, NO_FIELDS] = ['no status', 'no category', 'no fields'];
let clock = Date.now() - 3_600_000;
/** Keep a run as Sherlog does, with its row in the run-times index; newer than every run kept before it. */
function keep(issueKey, run) {
  clock += 1000;
  const kept = { updatedAt: clock, ...run };
  store.set(`run:${issueKey}`, kept);
  store.set(`run-times/${issueKey}`, { updatedAt: Math.floor(kept.updatedAt / 1000) });
  return kept;
}
/** A finished answer from monitoring naming `service`, its fix not checked yet. */
const answered = (service, extra = {}) => ({ kind: 'monitoring', phase: 'done', demo: false, requestId: '1764900000000-a1b2c3',
  verdict: { answer: service, escalation: null, causes: [{ service, confidence: 0.91 }] }, ...extra });

beforeEach(() => {
  store.clear(); secrets.clear(); broken.clear();
  admin = true;
  jira = fakeJira();
  urlOf = async (key) => `https://8f2c1a9e-0000-4000-8000-000000000001.hello.atlassian-dev.net/x1/${key}-a1b2c3`;
  secretRead = async (k) => secrets.get(k);
  secrets.set(GUARD_SECRET, SECRET);
  store.set(GUARD_KEY, { secretAt: 1 });
  store.set('run-times:filled', { at: 1, runs: 0 }); // the index was filled long ago (src/dashboard-page.js)
});

// --- the rule ----------------------------------------------------------------------------------------------------

test('a run holds a deploy of its root cause, in any case, until its fix check clears or someone signs off on that run', () => {
  const run = answered('checkout');
  const signoff = { by: 'Ana Lee', at: 1, reason: 'Rolled back by hand; error rate is flat again.', requestId: run.requestId, commentId: '9' };
  const cases = [
    [run, 'checkout', null, true],
    [answered('Checkout'), 'checkout', null, true],
    [run, 'payment', null, false],
    [run, 'checkou', null, false],
    [{ ...run, fixCheck: { cleared: false } }, 'checkout', null, true],
    [{ ...run, fixCheck: { cleared: false, partly: true } }, 'checkout', null, true],
    [{ ...run, fixCheck: { cleared: true } }, 'checkout', null, false],
    [run, 'checkout', signoff, false],
    [run, 'checkout', { ...signoff, requestId: '1764800000000-zzzzzz' }, true],
    [{ ...run, verdict: { answer: null, escalation: 'Handed to a person', causes: [{ service: 'checkout' }] } }, 'checkout', null, false],
    [{ ...run, kind: 'upload' }, 'checkout', null, false],
    [{ ...run, phase: 'investigating' }, 'checkout', null, false],
    [null, 'checkout', null, false],
  ];
  for (const [r, service, s, expected] of cases) assert.equal(holds(r, service, s), expected, JSON.stringify([r?.verdict?.answer, r?.fixCheck, service, s?.requestId]));
  assert.equal(holds(run, 'checkout'), true, 'no sign-off given');
});

test('a request is exactly a service, and optionally its commit and environment: read in lower case, else refused with why', () => {
  assert.deepEqual(readRequest('{"service":"checkout"}'), { service: 'checkout', commit: null, environment: null });
  assert.deepEqual(readRequest(JSON.stringify({ service: 'Cart-API', commit: '3F2A9C1', environment: 'prod-eu.1' })),
    { service: 'cart-api', commit: '3f2a9c1', environment: 'prod-eu.1' });
  assert.deepEqual(readRequest(JSON.stringify({ service: 'a', commit: 'a'.repeat(64), environment: 'E'.repeat(40) })),
    { service: 'a', commit: 'a'.repeat(64), environment: 'E'.repeat(40) });
  assert.deepEqual(readRequest(JSON.stringify({ service: 'checkout', commit: null, environment: null })), { service: 'checkout', commit: null, environment: null });
  const refusals = [
    ['', 'the body is not JSON'],
    ['{"service":', 'the body is not JSON'],
    ['["checkout"]', 'the body must be a JSON object: {"service": "checkout"}'],
    ['null', 'the body must be a JSON object: {"service": "checkout"}'],
    ['"checkout"', 'the body must be a JSON object: {"service": "checkout"}'],
    ['{}', 'service must be the name of a service, as Sherlog names it: such as checkout'],
    ['{"service":42}', 'service must be the name of a service, as Sherlog names it: such as checkout'],
    ['{"service":""}', 'service must be the name of a service, as Sherlog names it: such as checkout'],
    ['{"service":"check_out"}', 'service must be the name of a service, as Sherlog names it: such as checkout'],
    ['{"service":"-checkout"}', 'service must be the name of a service, as Sherlog names it: such as checkout'],
    ['{"service":"checkout-"}', 'service must be the name of a service, as Sherlog names it: such as checkout'],
    ['{"service":"1checkout"}', 'service must be the name of a service, as Sherlog names it: such as checkout'],
    [JSON.stringify({ service: 'a'.repeat(41) }), 'service must be the name of a service, as Sherlog names it: such as checkout'],
    ['{"service":"checkout\\n"}', 'service must be the name of a service, as Sherlog names it: such as checkout'],
    ['{"service":"checkout","commit":"3f2a9c"}', 'commit must be a commit SHA in hex, 7 to 64 characters'],
    [JSON.stringify({ service: 'checkout', commit: 'a'.repeat(65) }), 'commit must be a commit SHA in hex, 7 to 64 characters'],
    ['{"service":"checkout","commit":"3f2a9cg"}', 'commit must be a commit SHA in hex, 7 to 64 characters'],
    ['{"service":"checkout","commit":1234567}', 'commit must be a commit SHA in hex, 7 to 64 characters'],
    ['{"service":"checkout","environment":""}', 'environment must be a name of letters, digits, ".", "_" or "-", at most 40'],
    ['{"service":"checkout","environment":"prod eu"}', 'environment must be a name of letters, digits, ".", "_" or "-", at most 40'],
    ['{"service":"checkout","environment":".prod"}', 'environment must be a name of letters, digits, ".", "_" or "-", at most 40'],
    [JSON.stringify({ service: 'checkout', environment: 'e'.repeat(41) }), 'environment must be a name of letters, digits, ".", "_" or "-", at most 40'],
    ['{"service":"checkout","environment":["prod"]}', 'environment must be a name of letters, digits, ".", "_" or "-", at most 40'],
    ['{"service":"checkout","branch":"main"}', 'unexpected field "branch": send service, and optionally commit and environment'],
    [JSON.stringify({ service: 'checkout', [`x${'y'.repeat(80)}`]: 1 }), `unexpected field "x${'y'.repeat(39)}…": send service, and optionally commit and environment`],
    [JSON.stringify({ service: 'checkout', [`x${'y'.repeat(39)}`]: 1 }), `unexpected field "x${'y'.repeat(39)}": send service, and optionally commit and environment`],
  ];
  for (const [body, why] of refusals) {
    assert.throws(() => readRequest(body), (err) => err.status === 400 && err.message === why, body);
  }
});

// --- the decision, through the web trigger -------------------------------------------------------------------------

test('an open incident naming the service as its root cause, its fix not verified, holds the deploy: 409, logged with its key', async (t) => {
  const { log } = quiet(t);
  keep('OPS-12', answered('checkout'));
  jira.statusOf['OPS-12'] = 'indeterminate';
  assert.equal(await outcome({ service: 'checkout', commit: '3f2a9c1d', environment: 'production' }), 'held');
  assert.deepEqual(jira.seen, [{ method: 'POST', path: '/rest/api/3/issue/bulkfetch', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: { issueIdsOrKeys: ['OPS-12'], fields: ['status'] } }]);
  assert.deepEqual(said(log), ['sherlog deploy guard held checkout, commit 3f2a9c1d, to production: waiting on the fix check of OPS-12']);
  // in any case, and a new incident ("To Do") holds it as well
  jira.statusOf['OPS-12'] = 'new';
  assert.equal(await outcome({ service: 'CheckOut' }), 'held');
  assert.equal(said(log).at(-1), 'sherlog deploy guard held checkout: waiting on the fix check of OPS-12');
  // every open one is named, newest first
  keep('OPS-15', answered('checkout', { fixCheck: { cleared: false, at: 1 } }));
  jira.statusOf['OPS-15'] = 'indeterminate';
  assert.equal(await outcome({ service: 'checkout' }), 'held');
  assert.equal(said(log).at(-1), 'sherlog deploy guard held checkout: waiting on the fix check of OPS-15, OPS-12');
});

test('the deploy is clear once that incident is resolved, its fix verified, or signed off on its run; a sign-off on an earlier run does not count', async (t) => {
  const { log } = quiet(t);
  const run = keep('OPS-12', answered('checkout'));
  jira.statusOf['OPS-12'] = 'done';
  assert.equal(await outcome({ service: 'checkout' }), 'clear');
  assert.equal(said(log).at(-1), 'sherlog deploy guard cleared checkout: no open incident waits on its fix check');
  jira.statusOf['OPS-12'] = 'indeterminate';
  store.set('signoff:OPS-12', { by: 'Ana Lee', at: 1, reason: 'Rolled back by hand; error rate is flat.', requestId: '1764800000000-zzzzzz', commentId: '9' });
  assert.equal(await outcome({ service: 'checkout' }), 'held', 'signed off on an earlier run');
  store.set('signoff:OPS-12', { by: 'Ana Lee', at: 1, reason: 'Rolled back by hand; error rate is flat.', requestId: run.requestId, commentId: '9' });
  assert.equal(await outcome({ service: 'checkout' }), 'clear', 'signed off on this run');
  store.delete('signoff:OPS-12');
  keep('OPS-12', { ...run, fixCheck: { at: 2, cleared: true, service: 'checkout' } });
  jira.seen.length = 0;
  assert.equal(await outcome({ service: 'checkout' }), 'clear', 'fix verified');
  assert.deepEqual(jira.seen, [], 'Jira is not asked about a run that holds nothing');
});

test("each incident's record keeps the guard's change of mind: a hold once, however often it is asked, then a clear once", async (t) => {
  quiet(t);
  const entries = (key) => [...store].filter(([k]) => k.startsWith(`record:${key}:`)).map(([, e]) => [e.type, e.data]);
  const run = keep('OPS-12', answered('checkout'));
  jira.statusOf['OPS-12'] = 'indeterminate';
  keep('OPS-20', answered('checkout', { fixCheck: { at: 1, cleared: true, service: 'checkout' } })); // never held anything
  keep('OPS-21', answered('payment'));
  for (const commit of ['3f2a9c1d', 'aa11bb22', null]) assert.equal(await outcome({ service: 'checkout', commit, environment: 'production' }), 'held');
  assert.deepEqual(entries('OPS-12'), [['deploy-guard', { decision: 'held', service: 'checkout', commit: '3f2a9c1d', environment: 'production' }]]);
  assert.equal(store.get('record-heads/OPS-12').guard, 'held');
  keep('OPS-12', { ...run, fixCheck: { at: 2, cleared: true, service: 'checkout' } });
  for (let i = 0; i < 2; i += 1) assert.equal(await outcome({ service: 'checkout' }), 'clear');
  assert.deepEqual(entries('OPS-12').at(-1), ['deploy-guard', { decision: 'clear', service: 'checkout', commit: null, environment: null }]);
  assert.equal(entries('OPS-12').length, 2);
  assert.equal(store.get('record-heads/OPS-12').guard, 'clear');
  // an incident the guard never held gets no entry, and no record made for it; nor one of another service
  assert.deepEqual([entries('OPS-20'), entries('OPS-21')], [[], []]);
  assert.equal(store.get('record-heads/OPS-20'), undefined);
  // held again later: recorded again
  keep('OPS-12', { ...run, requestId: '1764900000001-b2c3d4' });
  assert.equal(await outcome({ service: 'checkout' }), 'held');
  assert.deepEqual(entries('OPS-12').map(([, d]) => d.decision), ['held', 'clear', 'held']);
});

test('other services, hand-overs, runs from a file or still running, and a site with no runs are clear, with Jira not asked', async (t) => {
  const { log } = quiet(t);
  assert.equal(await outcome({ service: 'checkout' }), 'clear', 'no runs at all');
  keep('OPS-1', answered('payment'));
  keep('OPS-2', answered('checkout', { verdict: { answer: null, escalation: 'Handed to a person', causes: [{ service: 'checkout', confidence: 0.5 }] } }));
  keep('OPS-3', answered('checkout', { kind: 'upload' }));
  keep('OPS-4', { kind: 'monitoring', phase: 'investigating', requestId: 'r' });
  keep('OPS-5', answered('checkout-api'));
  for (const key of ['OPS-1', 'OPS-2', 'OPS-3', 'OPS-4', 'OPS-5']) jira.statusOf[key] = 'indeterminate';
  assert.equal(await outcome({ service: 'checkout' }), 'clear');
  assert.deepEqual(jira.seen, []);
  assert.deepEqual(said(log), Array(2).fill('sherlog deploy guard cleared checkout: no open incident waits on its fix check'));
});

test('an incident Jira no longer has, or will not show, holds nothing; one without its status, or a demo incident, holds as any other', async (t) => {
  quiet(t);
  keep('OPS-12', answered('checkout'));
  assert.equal(await outcome({ service: 'checkout' }), 'clear', 'deleted: in issueErrors, not in issues');
  keep('INC-3', answered('checkout', { demo: true }));
  jira.statusOf['INC-3'] = 'indeterminate';
  assert.equal(await outcome({ service: 'checkout' }), 'held');
  assert.deepEqual(jira.seen.at(-1).body.issueIdsOrKeys, ['INC-3', 'OPS-12']);
  // a work item answered without its status may be open, so it holds
  for (const shape of [NO_STATUS, NO_CATEGORY, NO_FIELDS]) {
    jira.statusOf['INC-3'] = shape;
    assert.equal(await outcome({ service: 'checkout' }), 'held', shape);
  }
  jira.state.bare = true; // an answer with no list of work items cannot say which are open
  assert.equal(await outcome({ service: 'checkout' }), 'clear-unchecked');
});

test('the runs are asked about in batches Jira takes, 100 at a time, and one open incident among them holds', async (t) => {
  const { log } = quiet(t);
  const add = (from, to) => {
    for (let i = from; i <= to; i++) {
      keep(`OPS-${i}`, answered('checkout'));
      jira.statusOf[`OPS-${i}`] = i === 7 ? 'indeterminate' : 'done';
    }
  };
  add(1, 100);
  assert.equal(await outcome({ service: 'checkout' }), 'held');
  assert.deepEqual(jira.seen.map((s) => s.body.issueIdsOrKeys.length), [100], 'exactly one batch');
  jira.seen.length = 0;
  add(101, 150);
  assert.equal(await outcome({ service: 'checkout' }), 'held');
  assert.deepEqual(jira.seen.map((s) => s.body.issueIdsOrKeys.length), [100, 50]);
  assert.equal(said(log).at(-1), 'sherlog deploy guard held checkout: waiting on the fix check of OPS-7');
});

test('the commit is checked and logged, not matched: Sherlog keeps no deploy commit, so any deploy of the culprit is held', async (t) => {
  const { log } = quiet(t);
  keep('OPS-12', answered('checkout', { deploy: { service: 'checkout', began: 1, at: 1, replicaset: 'checkout-7c9d8f6b5d', namespace: 'shop' } }));
  jira.statusOf['OPS-12'] = 'indeterminate';
  for (const commit of ['3f2a9c1', 'ffffffffffffffffffffffffffffffffffffffff']) assert.equal(await outcome({ service: 'checkout', commit }), 'held', commit);
  assert.equal(said(log).at(-1), 'sherlog deploy guard held checkout, commit ffffffffffffffffffffffffffffffffffffffff: waiting on the fix check of OPS-12');
  assert.equal(await outcome({ service: 'cart', commit: '3f2a9c1' }), 'clear');
});

test('Jira or storage failing lets the deploy through, saying it was not checked, unless a Jira admin set the guard to fail closed', async (t) => {
  const { error } = quiet(t);
  keep('OPS-12', answered('checkout'));
  jira.statusOf['OPS-12'] = 'indeterminate';
  jira.state.fails = 503;
  assert.equal(await outcome({ service: 'checkout' }), 'clear-unchecked');
  assert.equal(said(error).at(-1), "sherlog deploy guard could not check checkout, so it lets the deploy through Error: Jira answered 503 for the incidents' statuses");
  store.set(GUARD_KEY, { secretAt: 1, failsClosed: true });
  assert.equal(await outcome({ service: 'checkout' }), 'held-unchecked');
  assert.equal(said(error).at(-1), "sherlog deploy guard could not check checkout, so it holds the deploy Error: Jira answered 503 for the incidents' statuses");
  jira.state.fails = null;
  broken.add('runs');
  assert.equal(await outcome({ service: 'cart' }), 'held-unchecked', 'the runs unreadable');
  assert.equal(said(error).at(-1), 'sherlog deploy guard could not check cart, so it holds the deploy Error: storage is down');
  broken.delete('runs');
  broken.add('unread:run:OPS-12'); // one run not read is not "no incident names it"
  assert.equal(await outcome({ service: 'checkout' }), 'held-unchecked', 'one run unreadable');
  assert.equal(said(error).at(-1), 'sherlog deploy guard could not check checkout, so it holds the deploy Error: 1 run could not be read');
  broken.delete('unread:run:OPS-12');
  broken.add('signoff:OPS-12');
  assert.equal(await outcome({ service: 'checkout' }), 'held-unchecked', 'the sign-off unreadable');
  // settings it cannot read, or none kept, are the defaults: it cannot know it was asked to fail closed
  broken.add(GUARD_KEY);
  assert.equal(await outcome({ service: 'checkout' }), 'clear-unchecked');
  assert.equal(said(error).at(-2), 'sherlog deploy guard could not read its settings, so it fails open Error: storage is down');
  broken.delete(GUARD_KEY);
  store.delete(GUARD_KEY);
  assert.equal(await outcome({ service: 'checkout' }), 'clear-unchecked');
});

// --- who may ask, and what -----------------------------------------------------------------------------------------

test("anything without the deploy guard's own secret is refused before its body is read, and is not counted", async (t) => {
  quiet(t);
  secrets.set(INTAKE_SECRET, 'the-intake-secret-is-another-one');
  const refused = [
    { auth: null }, { auth: `Bearer ${SECRET}x` }, { auth: `Bearer ${SECRET.slice(0, -1)}` }, { auth: SECRET }, { auth: `Basic ${SECRET}` },
    { auth: 'Bearer the-intake-secret-is-another-one' },
    { headers: { authorization: [`Bearer ${SECRET}`, `Bearer ${SECRET}`] } },
  ];
  for (const options of refused) assert.equal(await outcome('not even JSON', options), 'unauthorized', JSON.stringify(options));
  secrets.delete(GUARD_SECRET); // no secret made yet: everything is refused
  assert.equal(await outcome({ service: 'checkout' }), 'unauthorized');
  assert.equal(await outcome({ service: 'checkout' }, { auth: 'Bearer undefined' }), 'unauthorized');
  assert.deepEqual((await index.deployGuard(undefined)).outputKey, 'unauthorized', 'no request at all');
  assert.deepEqual(jira.seen, []);
  assert.ok(!store.has(USAGE), 'not even counted');
  secrets.set(GUARD_SECRET, SECRET);
  assert.equal(await outcome({ service: 'checkout' }, { headers: { AUTHORIZATION: `bearer ${SECRET}` } }), 'clear', 'any case, one value or a list');
});

test('a body over 1,000 bytes is refused by its bytes before it is parsed; a GET, or no body, is a bad request', async (t) => {
  const { log } = quiet(t);
  assert.equal(MAX_GUARD_BYTES, 1000);
  assert.equal(await outcome('é'.repeat(501)), 'too-large', '1,002 bytes in 501 characters');
  assert.equal(await outcome('x'.repeat(1000)), 'bad-request', 'at the limit: read, and refused as not JSON');
  assert.equal(said(log).at(-1), 'sherlog deploy guard refused the body is not JSON');
  assert.equal(await outcome({ service: 'checkout' }, { method: 'GET' }), 'bad-request');
  assert.equal(said(log).at(-1), 'sherlog deploy guard refused it takes a POST with a JSON body');
  assert.equal((await index.deployGuard({ ...request(''), body: undefined })).outputKey, 'bad-request');
  assert.equal(said(log).at(-1), 'sherlog deploy guard refused it takes a POST with a JSON body');
  assert.deepEqual(jira.seen, []);
});

test("each site's guard requests an hour are capped apart from the intake's: past the share refused before the body is read, counted again next hour", async (t) => {
  quiet(t);
  const hour = new Date().toISOString().slice(0, 13);
  store.set('intake:usage', { hour, count: INTAKE_PER_HOUR });
  store.set(USAGE, { hour, count: INTAKE_PER_HOUR - 1 });
  assert.equal(await outcome({ service: 'checkout' }), 'clear');
  assert.deepEqual(store.get(USAGE), { hour, count: INTAKE_PER_HOUR });
  assert.equal(await outcome({ service: 'checkout' }), 'rate-limited');
  assert.equal(await outcome('not even JSON'), 'rate-limited', 'refused before it is parsed');
  assert.deepEqual(store.get(USAGE), { hour, count: INTAKE_PER_HOUR });
  store.set(USAGE, { hour: '2026-01-01T00', count: INTAKE_PER_HOUR });
  assert.equal(await outcome({ service: 'checkout' }), 'clear');
  assert.deepEqual(store.get(USAGE), { hour, count: 1 });
});

test('a request that is not exactly a service and its optional commit and environment is refused, with why in the log, and nothing is read', async (t) => {
  const { log } = quiet(t);
  keep('OPS-12', answered('checkout'));
  jira.statusOf['OPS-12'] = 'indeterminate';
  for (const body of ['{"service":"check_out"}', '{"service":"checkout","commit":"main"}', '{"service":"checkout","branch":"main"}', '[]']) {
    assert.equal(await outcome(body), 'bad-request', body);
  }
  assert.deepEqual(said(log), ['sherlog deploy guard refused service must be the name of a service, as Sherlog names it: such as checkout',
    'sherlog deploy guard refused commit must be a commit SHA in hex, 7 to 64 characters',
    'sherlog deploy guard refused unexpected field "branch": send service, and optionally commit and environment',
    'sherlog deploy guard refused the body must be a JSON object: {"service": "checkout"}']);
  assert.deepEqual(jira.seen, []);
});

test('a failure before the decision is answered 500 and logged, never thrown', async (t) => {
  const { error } = quiet(t);
  secretRead = async () => { throw new Error('storage is down'); };
  assert.equal(await outcome({ service: 'checkout' }), 'failed');
  assert.equal(said(error)[0], 'sherlog deploy guard failed Error: storage is down');
});

// --- Sherlog settings ------------------------------------------------------------------------------------------------

test("settings show a Jira admin the guard's address and whether it fails closed, never the secret, which is made, shown once and rotated", async (t) => {
  quiet(t);
  store.delete(GUARD_KEY);
  secrets.clear();
  const url = 'https://8f2c1a9e-0000-4000-8000-000000000001.hello.atlassian-dev.net/x1/sherlog-deploy-guard-a1b2c3';
  assert.deepEqual(await call('guard:get'), { url, secretAt: null, failsClosed: false });
  const made = await call('guard:secret');
  assert.match(made.secret, /^[A-Za-z0-9_-]{43}$/, '32 random bytes');
  assert.ok(Math.abs(made.secretAt - Date.now()) < 5000);
  assert.equal(secrets.get('deploy-guard-secret'), made.secret, 'its own Forge secret, not the intake');
  assert.deepEqual(await call('guard:get'), { url, secretAt: made.secretAt, failsClosed: false });
  assert.deepEqual(await call('guard:mode', { failsClosed: true }), { failsClosed: true });
  // kept under the names a later version reads
  assert.deepEqual(store.get('deploy-guard'), { secretAt: made.secretAt, failsClosed: true });
  assert.ok(!JSON.stringify(await call('guard:get')).includes(made.secret));
  const rotated = await call('guard:secret');
  assert.notEqual(rotated.secret, made.secret);
  assert.deepEqual(store.get(GUARD_KEY), { secretAt: rotated.secretAt, failsClosed: true }, 'rotating keeps the mode');
  assert.equal(await outcome({ service: 'checkout' }, { auth: `Bearer ${made.secret}` }), 'unauthorized', 'the old one stops at once');
  assert.equal(await outcome({ service: 'checkout' }, { auth: `Bearer ${rotated.secret}` }), 'clear');
  assert.deepEqual(await call('guard:mode', { failsClosed: false }), { failsClosed: false });
  assert.deepEqual(await call('guard:get'), { url, secretAt: rotated.secretAt, failsClosed: false });
});

test('settings refuse anyone but a Jira admin, and a mode that is not true or false; an address Forge cannot give is none', async (t) => {
  const { error } = quiet(t);
  for (const payload of [{}, { failsClosed: 'true' }, { failsClosed: 1 }, { failsClosed: null }]) {
    assert.deepEqual(await call('guard:mode', payload), { error: 'Say whether the deploy guard fails closed: true or false.' }, JSON.stringify(payload));
  }
  assert.deepEqual(await defs['guard:mode']({ context: {} }), { error: 'Say whether the deploy guard fails closed: true or false.' }, 'no payload');
  assert.deepEqual(store.get(GUARD_KEY), { secretAt: 1 });
  urlOf = async () => { throw new Error('Internal error occurred: Failed to get web trigger URL.'); };
  assert.equal((await call('guard:get')).url, null);
  assert.equal(said(error)[0], 'sherlog deploy guard address not read Error: Internal error occurred: Failed to get web trigger URL.');
  admin = false;
  for (const name of ['guard:get', 'guard:secret', 'guard:mode']) {
    assert.deepEqual(await call(name, { failsClosed: true }), { error: 'Only a Jira admin can set up the deploy guard.' }, name);
  }
  assert.equal(secrets.get(GUARD_SECRET), SECRET);
  assert.deepEqual(store.get(GUARD_KEY), { secretAt: 1 });
});

test('every answer is one of the static outputs both manifests declare', () => {
  assert.deepEqual(Object.values(OUT).sort(), ['bad-request', 'clear', 'clear-unchecked', 'failed', 'held', 'held-unchecked', 'rate-limited',
    'too-large', 'unauthorized']);
});
