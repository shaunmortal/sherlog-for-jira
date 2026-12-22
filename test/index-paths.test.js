// The Forge glue in src/index.js on its less-travelled paths, with Forge's storage, queue, resolver and Jira API
// replaced by small fakes (as in index.test.js): attached telemetry read from Jira, a drill through Sherlog's lab, a
// store that cannot be read, settings and feedback refusals, the rollback request and the fix check when Jira or
// the store says no, and the triggers when Jira cannot be asked.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Filter, FilterConditions, Sort, entityStore, mypermissions, route, setIn } from './forge-fakes.js';
import { readFileSync } from 'node:fs';
import SAMPLE from '../src/samples/checkout-outage.js';
import { presetOf } from '../src/presets.js';
import { problemsOf } from '../src/settings.js';
import { CALLS } from '../src/engine/incident.js';

const store = new Map();
const lacking = new Set(); // the Jira permissions on work items and projects the person asking does not hold
const secrets = new Map();
const pushed = [];
const defs = {};
let jira = async () => ({ ok: true, status: 200, json: async () => ({}) });
let sherlogFetch = async () => { throw new Error('no network in tests'); };
let llm = async () => { throw new Error('no model in tests'); };
let queueDown = false;

mock.module('@forge/kvs', {
  namedExports: {
    kvs: {
      get: async (k) => store.get(k),
      set: setIn(store),
      delete: async (k) => { store.delete(k); },
      ...entityStore(store),
      getSecret: async (k) => secrets.get(k),
      setSecret: async (k, v) => { secrets.set(k, v); },
      deleteSecret: async (k) => { secrets.delete(k); },
      query: () => ({
        prefix: '',
        where(_, cond) { this.prefix = cond.prefix; return this; },
        limit() { return this; },
        cursor() { return this; },
        async getMany() {
          return { results: [...store].filter(([k]) => k.startsWith(this.prefix)).map(([key, value]) => ({ key, value })) };
        },
      }),
    },
    WhereConditions: { beginsWith: (prefix) => ({ prefix }) },
    Filter,
    FilterConditions,
    Sort,
  },
});
mock.module('@forge/llm', { namedExports: { list: async () => null, chat: (...a) => llm(...a) } });
mock.module('@forge/events', { namedExports: {
  Queue: class { async push(e) { if (queueDown) throw new Error('The queue is unavailable.'); pushed.push(e); } },
  InvocationError: class { constructor(retryOptions) { this.retryOptions = retryOptions; } },
  InvocationErrorCode: { FUNCTION_UPSTREAM_RATE_LIMITED: 'FUNCTION_UPSTREAM_RATE_LIMITED' },
} });
mock.module('@forge/resolver', {
  defaultExport: class { define(name, fn) { defs[name] = fn; } getDefinitions() { return defs; } },
});
mock.module('@forge/api', {
  defaultExport: {
    asUser: () => ({ requestJira: (p, o) => mypermissions(p, lacking) ?? jira(p, o, 'user'), requestConfluence: (p, o) => jira(p, o, 'user') }),
    asApp: () => ({ requestJira: (p, o) => jira(p, o, 'app') }),
  },
  namedExports: {
    fetch: (...a) => sherlogFetch(...a),
    route,
  },
});

const index = await import('../src/index.js');
const { REPLACED, saveRun } = await import('../src/shared.js');
const call = (name, payload = {}, issue = 'INC-1') => defs[name]({ payload, context: { cloudId: 'c1', extension: { issue: { key: issue } } } });
const ok = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
const quiet = (t) => { t.mock.method(console, 'error', () => {}); t.mock.method(console, 'log', () => {}); };
const job = (issueKey, requestId, request) => ({ body: { issueKey, cloudId: 'c1', requestId, request } });
const queued = (issueKey, requestId, kind) => store.set(`run:${issueKey}`, { phase: 'queued', kind, requestId, updatedAt: Date.now() });
const DONE = { phase: 'done', kind: 'monitoring', requestId: 'R', updatedAt: 1,
  verdict: { answer: 'cache', causes: [{ service: 'cache', confidence: 0.9, verified: true, reason: 'its latency rose first' }],
    why_not: { checkout: 'it calls cache, so its latency_ms can come from cache' } } };
const ADMIN = ['mypermissions', () => ok({ permissions: { ADMINISTER: { havePermission: true } } })];

/** Jira and Confluence answering by the first route whose piece of the path matches, else as an issue anyone can see.
    Everything asked is returned, in order. */
function answering(...routes) {
  const asked = [];
  jira = async (path, opts = {}, as) => {
    asked.push({ path: String(path), as, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null, headers: opts.headers });
    const hit = routes.find(([piece]) => String(path).includes(piece));
    return hit ? hit[1](opts) : ok({ fields: { summary: ' Checkout slow ' } });
  };
  return asked;
}

const uses = (...tools) => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '',
  tool_calls: tools.map(([name, args], i) => ({ id: `u${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) } }] });
/** A model that reads one metric of `service`, then names it the cause, citing that call. */
function modelNaming(service, metric = 'latency_ms', confidence = 0.9) {
  const script = [uses(['get_metric', { service, metric }]), uses(['submit_ranking', { ticket_note: 'n', customer_update: 'u',
    causes: [{ service, fault_type: 'latency', reason: 'r', confidence, evidence: ['c1'] }] }])];
  return async () => script.shift();
}

beforeEach(() => {
  store.clear(); secrets.clear(); lacking.clear(); pushed.length = 0; queueDown = false;
  jira = async () => ok({});
  sherlogFetch = async () => { throw new Error('no network in tests'); };
  llm = async () => { throw new Error('no model in tests'); };
});

// --- attached telemetry ---------------------------------------------------------------------------------------------

test('the panel lists only the JSON attachments small enough to investigate, read as the app', async () => {
  const asked = answering(['fields=attachment', () => ok({ fields: { attachment: [{ id: 7, filename: 'Outage.JSON', size: 1000 },
    { id: 8, filename: 'graph.png', size: 10 }, { id: 9, filename: 'huge.json', size: 2_000_001 }] } })]);
  assert.deepEqual(await call('attachments'), [{ id: '7', filename: 'Outage.JSON', size: 1000 }]);
  assert.deepEqual([asked[0].path, asked[0].as], ['/rest/api/3/issue/INC-1?fields=attachment', 'app']);
  answering(['fields=attachment', () => ok({}, 404)]);
  await assert.rejects(call('attachments'), /Jira answered 404 for INC-1/);
});

test('an attached file is investigated inside Atlassian; one Jira will not give, or that is not JSON, fails the run in plain words', async (t) => {
  quiet(t);
  const runOn = async (attachment) => {
    queued('INC-5', 'U', 'upload');
    answering(['/attachment/content/42', () => attachment], ['/comment', () => ok({}, 201)]);
    llm = modelNaming('cache');
    await index.runJob(job('INC-5', 'U', { kind: 'upload', attachmentId: '42' }));
    return store.get('run:INC-5');
  };
  const done = await runOn(ok(SAMPLE));
  assert.deepEqual([done.phase, done.kind, done.verdict.answer, done.commented], ['done', 'upload', 'cache', true]);
  // an answer of Sherlog's own on this site was judged wrong: the next run from the team's telemetry is held to 85%
  await saveRun('INC-4', { ...DONE, feedback: { right: false, cause: 'db' } });
  const careful = async (confidence) => {
    queued('INC-5', 'U', 'upload');
    answering(['/attachment/content/42', () => ok(SAMPLE)], ['/comment', () => ok({}, 201)]);
    llm = modelNaming('cache', 'latency_ms', confidence);
    await index.runJob(job('INC-5', 'U', { kind: 'upload', attachmentId: '42' }));
    return store.get('run:INC-5');
  };
  const held = await careful(0.82);
  assert.deepEqual([held.verdict.answer, held.verdict.escalation, held.careful], [undefined, 'confidence 82% is below 85%', { since: 'INC-4', right: 0, need: 3 }]);
  assert.equal((await careful(0.9)).verdict.answer, 'cache');
  // investigating the incident it got wrong again does not make the site forget: the newer run carries the time of that answer
  const judgedAt = store.get('run:INC-4').updatedAt;
  answering(ADMIN, ['/comment', () => ok({}, 201)]);
  const again = await call('start', { kind: 'sample' }, 'INC-4');
  assert.deepEqual([again.phase, store.get('run:INC-4').wrongBefore], ['queued', judgedAt]);
  llm = modelNaming('cache');
  await index.runJob(job('INC-4', again.requestId, { kind: 'sample' }));
  assert.deepEqual([store.get('run:INC-4').phase, store.get('run:INC-4').wrongBefore], ['done', judgedAt]);
  assert.deepEqual((await careful(0.82)).careful, { since: 'INC-4', right: 0, need: 3 });
  store.delete('run:INC-4');
  assert.deepEqual([(await careful(0.82)).verdict.answer, store.get('run:INC-5').careful], ['cache', undefined]); // and at its usual bar it stands
  const refused = await runOn(ok({}, 404));
  assert.deepEqual([refused.phase, refused.error], ['failed', 'Could not read the attachment (Jira answered 404).']);
  const garbled = await runOn({ ok: true, status: 200, text: async () => '<html>not json</html>' });
  assert.match(garbled.error, /not valid JSON: it should be a sherlog-incident\/1 document/);
  assert.match((await runOn(ok({ format: 'sherlog-incident/1' }))).error, /^The telemetry was refused: /);
});

test('a sherlog-incident/1 file attached to an issue starts its own run; other files and unreadable ones are left alone', async (t) => {
  quiet(t);
  const attached = (over = {}) => ({ attachment: { id: 42, issueId: 10007, fileName: 'outage.json', size: 5000, ...over } });
  const context = { installContext: 'ari:cloud:jira::site/c9' };
  const asked = answering(['/attachment/content/', () => ok({ format: 'sherlog-incident/1' })], ['/issue/10007', () => ok({ key: 'INC-7' })]);
  await index.onAttachmentEvent(attached({ fileName: 'photo.png' }), context);
  await index.onAttachmentEvent(attached({ size: 2_000_001 }), context);
  assert.equal(asked.length, 0); // not worth reading
  await index.onAttachmentEvent(attached(), context);
  assert.deepEqual(pushed.map((p) => p.body), [{ issueKey: 'INC-7', cloudId: 'c9', requestId: store.get('run:INC-7').requestId,
    request: { kind: 'upload', attachmentId: '42' } }]);
  assert.equal(store.get('run:INC-7').by, 'automation');
  // attached to an incident whose verdict the deploy guard holds on, a file replaces nothing: the hold stays
  store.set('run:INC-7', { phase: 'done', kind: 'monitoring', requestId: 'H', updatedAt: 1, verdict: { answer: 'cache', causes: [] } });
  store.set('deploy-guard', { secretAt: 1 });
  await index.onAttachmentEvent(attached(), context);
  assert.equal(store.get('run:INC-7').requestId, 'H');
  assert.equal(pushed.length, 1);
  store.delete('deploy-guard');
  for (const content of [ok({ format: 'something-else/1' }), ok({}, 403), { ok: true, status: 200, text: async () => 'not json' }]) {
    answering(['/attachment/content/', () => content]);
    await index.onAttachmentEvent(attached({ issueId: 10008 }), context);
  }
  answering(['/attachment/content/', () => ok({ format: 'sherlog-incident/1' })], ['/issue/10009', () => ok({}, 404)]);
  await index.onAttachmentEvent(attached({ issueId: 10009 }), context); // the issue cannot be read: logged, not thrown
  assert.equal(pushed.length, 1);
  assert.match(String(console.error.mock.calls.at(-1).arguments[1]), /Jira answered 404/);
});

// --- what a start refuses, and the lab ------------------------------------------------------------------------------

test('a start is refused in plain words for an unknown kind, a drill with nothing picked, or a file not picked', async () => {
  assert.equal((await call('start', { kind: 'reboot-everything' })).refused, 'Unknown kind of run.');
  assert.equal((await call('start', null)).refused, 'Unknown kind of run.');
  assert.equal((await call('start', { kind: 'drill', service: 'payments' })).refused, 'Pick a service and a fault for the drill.');
  assert.equal((await call('start', { kind: 'upload', attachmentId: '../7' })).refused, 'Pick an attachment.');
  assert.equal(pushed.length, 0);
  assert.equal(store.get('run:INC-1'), undefined);
});

test('a file is investigated from the panel only when it is attached to that work item, never one from elsewhere on the site', async () => {
  const asked = answering(['/issue/INC-1?fields=attachment', () => ok({ fields: { attachment: [{ id: 42, filename: 'outage.json', size: 5000 }] } })]);
  assert.equal((await call('start', { kind: 'upload', attachmentId: '777' })).refused, 'Pick an attachment.'); // another project's file
  assert.equal(pushed.length, 0);
  assert.equal(store.get('run:INC-1'), undefined);
  assert.ok(asked.every((a) => !String(a.path ?? a).includes('/attachment/content/')));
  assert.equal((await call('start', { kind: 'upload', attachmentId: '42' })).phase, 'queued');
  assert.deepEqual(pushed.at(-1).body.request, { kind: 'upload', attachmentId: '42' });
});

test("the panel's lab choices come from Sherlog, asked in this site's name with the partner key", async (t) => {
  process.env.SHERLOG_PARTNER_KEY = 'partner-key';
  t.after(() => { delete process.env.SHERLOG_PARTNER_KEY; });
  let asked;
  sherlogFetch = async (url, init) => {
    asked = { url, headers: init.headers };
    return ok({ real: { enabled: true, services: ['payments', 'cart'] }, faults: { latency: {}, errors: {} } });
  };
  assert.deepEqual(await call('meta'), { labOn: true, services: ['payments', 'cart'], faults: ['latency', 'errors'] });
  assert.equal(asked.url, 'https://sherlog-jade.vercel.app/api/meta');
  assert.deepEqual([asked.headers['x-sherlog-key'], asked.headers['x-sherlog-site']], ['partner-key', 'c1']);
  sherlogFetch = async () => ok({});
  assert.deepEqual(await call('meta'), { labOn: false, services: [], faults: [] });
});

test("a drill runs in Sherlog's lab: started, investigated, rolled back and judged there, then kept and commented here", async (t) => {
  quiet(t);
  const lab = {
    'POST /api/chaos': { lab: 'L1' },
    'POST /api/moriarty': { lab: 'L1', taunt: 'You will not find this one.' },
    'GET /api/chaos/events?lab=L1&start=0': { events: [{ type: 'lab', phase: 'window' }], next: 1 },
    'POST /api/chaos/investigate': { polling: true },
    'GET /api/chaos/agent?lab=L1&start=0': { next: 4, events: [
      { type: 'tool', id: 'c0', name: 'top_anomalies', args: {}, text: '[c0] top_anomalies()\npayments latency_ms z= +9.0   normal 50 -> now 500' },
      { type: 'verdict', answer: 'payments', causes: [{ service: 'payments', fault_type: 'latency', confidence: 0.9, reason: 'slow', evidence: ['c0'], verified: true }] },
      { type: 'lab', phase: 'rolling_back', service: 'payments' }, { type: 'agent_end' }] },
    'GET /api/chaos/events?lab=L1&start=1': { events: [{ type: 'lab', phase: 'after_done' }], next: 2 },
    'POST /api/chaos/judge': { events: [{ type: 'real_rollback', service: 'payments', proves: true, still_alarming: [] },
      { type: 'truth', root: 'payments', fault: 'latency', ai_top1: true }] },
  };
  const asked = [];
  sherlogFetch = async (url, init) => {
    const what = `${init.method} ${url.replace('https://sherlog-jade.vercel.app', '')}`;
    asked.push([what, init.body ? JSON.parse(init.body) : null]);
    return ok(lab[what]);
  };
  const comments = answering(['/comment', () => ok({}, 201)]);
  queued('INC-3', 'D', 'drill');
  await index.runJob(job('INC-3', 'D', { kind: 'drill', service: 'payments', fault: 'latency' }));
  const run = store.get('run:INC-3');
  assert.deepEqual(asked[0], ['POST /api/chaos', { service: 'payments', fault: 'latency', model: 'auto' }]);
  assert.deepEqual(asked.map(([what]) => what), Object.keys(lab).filter((k) => k !== 'POST /api/moriarty'));
  assert.deepEqual([run.phase, run.kind, run.verdict.answer, run.rolledBack, run.commented], ['done', 'drill', 'payments', 'payments', true]);
  assert.deepEqual(run.rollback, { service: 'payments', proves: true, stillAlarming: [] });
  assert.deepEqual(run.truth, { root: 'payments', fault: 'latency', decoy: null, aiRight: true });
  assert.deepEqual(run.trail, [{ id: 'c0', call: 'top_anomalies()', saw: 'payments latency_ms z= +9.0   normal 50 -> now 500' }]);
  assert.match(JSON.stringify(comments.find((c) => c.path.endsWith('/comment')).body), /Rolled back payments on the running system: the outage stopped/);

  queued('INC-3', 'M', 'moriarty');
  await index.runJob(job('INC-3', 'M', { kind: 'moriarty' }));
  assert.deepEqual([store.get('run:INC-3').kind, store.get('run:INC-3').taunt, store.get('run:INC-3').service],
    ['moriarty', 'You will not find this one.', null]);
});

test("Sherlog's own refusal of a drill reaches the person as its words; any other failure says only that the run failed", async (t) => {
  quiet(t);
  const failedWith = async (fetchAnswer) => {
    sherlogFetch = fetchAnswer;
    queued('INC-3', 'D', 'drill');
    await index.runJob(job('INC-3', 'D', { kind: 'drill', service: 'payments', fault: 'latency' }));
    return store.get('run:INC-3');
  };
  const refused = await failedWith(async () => ok({ detail: "Today's live runs are used up." }, 429));
  assert.deepEqual([refused.phase, refused.error], ['failed', "Today's live runs are used up."]);
  const broke = await failedWith(async () => { throw new Error('connect ECONNREFUSED 10.0.0.7:443'); });
  assert.deepEqual([broke.phase, broke.error], ['failed', 'The run failed.']); // nothing internal is shown
});

// --- how a run ends -------------------------------------------------------------------------------------------------

test('a verdict is kept when Jira refuses the comment, or the searchable property, and the panel says the comment is missing', async (t) => {
  quiet(t);
  const sampleRun = async (...routes) => {
    queued('INC-2', 'R', 'sample');
    llm = modelNaming('cache');
    answering(...routes);
    await index.runJob(job('INC-2', 'R', { kind: 'sample' }));
    return store.get('run:INC-2');
  };
  const uncommented = await sampleRun(['/comment', () => ok({}, 403)]);
  assert.deepEqual([uncommented.phase, uncommented.verdict.answer, uncommented.commented], ['done', 'cache', undefined]);
  assert.equal(uncommented.commentError, 'The verdict is here, but Jira refused the comment.');
  for (const property of [() => ok({}, 403), () => { throw new Error('network'); }]) {
    const run = await sampleRun(['/properties/sherlog.verdict', property]);
    assert.deepEqual([run.phase, run.verdict.answer, run.commented, run.commentError], ['done', 'cache', true, undefined]);
  }
});

test('a run from monitoring with no store connected fails by saying how to connect one', async (t) => {
  quiet(t);
  queued('INC-2', 'R', 'monitoring');
  await index.runJob(job('INC-2', 'R', { kind: 'monitoring', end: Date.now() / 1000 }));
  assert.deepEqual([store.get('run:INC-2').phase, store.get('run:INC-2').error],
    ['failed', 'Connect your monitoring first: a Jira admin can add it in Jira settings, Apps, Sherlog settings.']);
});

test("a run replaced by a newer one while Atlassian's Claude was busy neither retries nor writes over the newer one", async (t) => {
  quiet(t);
  t.mock.method(Math, 'random', () => 0); // no waiting between the quick retries
  queued('INC-9', 'A', 'sample');
  llm = async () => {
    queued('INC-9', 'B', 'sample'); // clicked again meanwhile
    throw Object.assign(new Error('slow down'), { status: 429 });
  };
  assert.equal(await index.runJob(job('INC-9', 'A', { kind: 'sample' })), undefined); // no retry asked of the queue
  assert.deepEqual([store.get('run:INC-9').requestId, store.get('run:INC-9').phase, store.get('run:INC-9').retry], ['B', 'queued', undefined]);
});

// --- the team's word, the dashboard, the settings -------------------------------------------------------------------

test("the team's word on a finished verdict is kept with it; without a verdict or a yes-or-no it is refused", async () => {
  assert.match((await call('feedback', { right: true })).refused, /no finished verdict/);
  store.set('run:INC-1', DONE);
  assert.equal((await call('feedback', { right: 'yes' })).refused, 'Say whether Sherlog was right.');
  assert.equal(store.get('run:INC-1').feedback, undefined);
  const said = await call('feedback', { right: false, cause: '  the database  ' });
  assert.deepEqual([said.feedback.right, said.feedback.cause], [false, 'the database']);
  assert.deepEqual(store.get('run:INC-1').feedback, said.feedback);
  assert.equal(store.get('run:INC-1').verdict.answer, 'cache'); // the verdict itself is untouched
  // a panel left open on an older run: what is done there is refused, and the newer run is as it was
  const newer = { ...DONE, requestId: 'R2' };
  store.set('run:INC-1', newer);
  assert.deepEqual(await call('feedback', { right: true, shown: 'R' }), { refused: REPLACED });
  for (const name of ['verifyFix', 'rollback', 'pir', 'signoff']) {
    assert.deepEqual(await call(name, { shown: 'R', reason: 'Rolled back by hand, checked on the board.' }), { error: REPLACED }, name);
  }
  assert.deepEqual(store.get('run:INC-1'), newer);
  assert.equal((await call('feedback', { right: true, shown: 'R2' })).feedback.right, true); // the run it shows: kept
  // a fix check kept between the word's read of the run and its write: both stay, neither written over
  const fixCheck = { at: 2, cleared: true, service: 'cache' };
  const read = store.get.bind(store);
  let landed = false;
  store.get = (key) => {
    const value = read(key);
    if (key === 'run:INC-1' && !landed) {
      landed = true;
      store.set(key, { ...value, fixCheck, rev: 'the fix check' });
    }
    return value;
  };
  try {
    assert.equal((await call('feedback', { right: false, cause: 'db' })).feedback.cause, 'db');
  } finally {
    store.get = read;
  }
  assert.deepEqual([store.get('run:INC-1').fixCheck, store.get('run:INC-1').feedback.cause], [fixCheck, 'db']);
});

test("the dashboard sends Jira's search only real issue keys, and says so plainly when the search fails", async (t) => {
  quiet(t);
  const none = answering();
  assert.deepEqual(await call('dashboard'), { runs: [] });
  assert.deepEqual(none, [], 'no runs: Jira is not asked');
  store.clear(); // the runs below were kept before the index: the next read fills it
  store.set('run:INC-1', DONE);
  // never keys Sherlog wrote; never part of a query
  for (const key of ['X-1) OR project = SEC', 'x OR INC-2', 'INC-3 OR key = SEC-1']) store.set(`run:${key}`, DONE);
  const asked = answering(['search/jql', () => ok({ issues: [{ key: 'INC-1' }] })]); // Jira gave no fields
  assert.deepEqual((await call('dashboard')).runs.map((r) => [r.issueKey, r.summary, r.created]), [['INC-1', '', null]]);
  assert.match(decodeURIComponent(asked[0].path), /jql=key in \(INC-1\)&fields=summary,created,status&/);
  assert.equal(asked[0].headers.Accept, 'application/json');
  answering(['search/jql', () => ok({}, 500)]);
  assert.deepEqual(await call('dashboard'), { error: 'Sherlog could not read its investigations right now. Try again in a minute.' });
  const [what, err] = console.error.mock.calls.at(-1).arguments;
  assert.deepEqual([what, err.message], ['sherlog dashboard failed', 'Jira search answered 500']);
});

test("an answer from Jira's search with no issues in it shows none", async () => {
  const { visibleIssues } = await import('../src/dashboard-page.js');
  answering(['search/jql', () => ok({})]);
  assert.deepEqual([...(await visibleIssues(['INC-1']))], []);
});

test('settings saved before presets existed load unchanged, read as Custom, and save again exactly as they were', async () => {
  answering(ADMIN);
  const before = { url: 'https://prom.example.com', auto: false, demo: false, config: {
    queries: { latency_ms: 'avg by (app) (latency_ms)', error_rate: 'avg by (app) (errors)', cpu_pct: 'c', memory_mb: 'd' },
    service_label: 'app', calls: { cart: ['db'], db: [] }, rename: { 'cart-v2': 'cart' }, deploy_label: 'label_app' } };
  store.set('source', before);
  const shown = await call('settings:get');
  assert.deepEqual(shown.config, before.config);
  assert.deepEqual(presetOf(shown.config), { id: 'custom', label: 'app' });
  // the page shows them as JSON, checks them field by field, and saves that JSON back
  const typed = { url: shown.url, config: JSON.stringify(shown.config, null, 2), auto: shown.auto };
  assert.deepEqual(problemsOf(typed), {});
  assert.deepEqual(await call('settings:save', typed), { saved: true, demo: false });
  assert.deepEqual(store.get('source'), before);
});

test('settings are shown to and tested by a Jira admin only; a bad URL is refused, and the token goes when asked or with the demo store', async () => {
  for (const name of ['settings:get', 'settings:test']) assert.match((await call(name, { url: 'https://prom.example.com' })).error, /^Only a Jira admin can/);
  assert.deepEqual(await call('source:status'), { connected: false, demo: false, auto: true });
  answering(ADMIN);
  assert.deepEqual(await call('settings:get'), { url: '', config: null, auto: true, demo: false, nothingStandsOut: false, hasToken: false,
    lokiUrl: '', lokiQuery: '', hasLokiToken: false, gateFailsClosed: false, gateSeparateDuties: false, gateSeen: null, gate: null });
  assert.match((await call('settings:save', { url: 'http://prom.example.com' })).error, /must start with https:\/\//);
  assert.equal(store.get('source'), undefined);
  const config = { queries: { latency_ms: 'a', error_rate: 'b', cpu_pct: 'c', memory_mb: 'd' } };
  await call('settings:save', { url: 'https://prom.example.com', token: 's3cret', auto: false, config });
  assert.deepEqual(await call('source:status'), { connected: true, demo: false, auto: false });
  await call('settings:save', { url: 'https://prom.example.com', config }); // saved again with the token field left empty
  assert.equal(secrets.get('source-token'), 's3cret');
  await call('settings:save', { url: 'https://prom.example.com', config, clearToken: true });
  assert.equal(secrets.has('source-token'), false);
  secrets.set('source-token', 's3cret');
  assert.deepEqual(await call('settings:save', { url: 'https://sherlog-jade.vercel.app/demo/prometheus' }), { saved: true, demo: true });
  assert.equal(secrets.has('source-token'), false); // the demo store needs none, so none is kept
  assert.deepEqual(await call('source:status'), { connected: true, demo: true, auto: true });
  await call('settings:save', { url: 'https://sherlog-jade.vercel.app/demo/prometheus', nothingStandsOut: true });
  assert.equal((await call('settings:get')).nothingStandsOut, true);
});

test("the resolve gate's stricter mode is kept by a Jira admin, and settings show when the gate was last seen working", async () => {
  const seen = { issueKey: 'INC-12', at: Date.UTC(2026, 11, 5, 10), result: false };
  store.set('gate:seen', seen);
  assert.match((await call('settings:save', { url: 'https://sherlog-jade.vercel.app/demo/prometheus', gateFailsClosed: true })).error, /^Only a Jira admin/);
  assert.equal(store.get('source'), undefined);
  answering(ADMIN);
  await call('settings:save', { url: 'https://sherlog-jade.vercel.app/demo/prometheus', gateFailsClosed: true, gateSeparateDuties: true });
  assert.deepEqual(store.get('source'), { url: 'https://sherlog-jade.vercel.app/demo/prometheus', config: null, auto: true, demo: true,
    gateFailsClosed: true, gateSeparateDuties: true });
  const gate = { projectKey: 'INC', projectId: '10000', issueTypes: ['10001'], ari: 'ari:cloud:ecosystem::extension/a/e/static/sherlog-fix-gate',
    at: 1, workflows: [{ id: 'wf-inc', name: 'Incident workflow', transitions: [{ id: '21', name: 'Resolve' }] }] };
  store.set('gate:installed', gate); // what "Add the resolve gate for me" keeps (src/gate-setup.js)
  const shown = await call('settings:get');
  assert.deepEqual([shown.gateFailsClosed, shown.gateSeparateDuties, shown.gateSeen, shown.gate], [true, true, seen, gate]);
  await call('settings:save', { url: 'https://sherlog-jade.vercel.app/demo/prometheus', gateFailsClosed: 'yes' });
  assert.deepEqual([(await call('settings:get')).gateFailsClosed, (await call('settings:get')).gateSeparateDuties], [false, false]);
});

test('testing the demo store on the settings page reads the store bundled in the app: an alarm in the shop, no request', async (t) => {
  answering(ADMIN);
  const asked = [];
  sherlogFetch = async (url) => { asked.push(url); throw new Error('no network in tests'); };
  t.mock.method(Date, 'now', () => 1765000000 * 1000); // the demo store's outage then: email failing
  const tested = await call('settings:test', { url: 'https://sherlog-jade.vercel.app/demo/prometheus' });
  assert.equal(tested.services.length, 11);
  assert.equal(tested.alarm, true);
  assert.ok(tested.abnormal.includes('email'), `${tested.abnormal}`);
  assert.deepEqual(asked, []);
});

test("testing a store says what went wrong in words an admin can act on, and uses the kept token when none is typed", async (t) => {
  quiet(t);
  answering(ADMIN);
  secrets.set('source-token', 'kept');
  const payload = { url: 'https://prom.example.com', config: { queries: { latency_ms: 'a', error_rate: 'b', cpu_pct: 'c', memory_mb: 'd' } } };
  store.set('source', { url: payload.url }); // the address the token was saved for
  const answers = [
    [async () => { throw new Error('getaddrinfo ENOTFOUND'); }, /could not reach your monitoring store.*reachable from the internet/],
    [async () => ({ ok: false, status: 401, text: async () => 'Unauthorized' }), /^Your monitoring store answered 401: check its token in Sherlog settings\.$/],
    [async () => ({ ok: false, status: 500, text: async () => 'oops' }), /^Your monitoring store answered 500\.$/],
    [async () => ({ ok: true, status: 200, text: async () => 'x'.repeat(5_000_001) }), /too large for one 10-minute window/],
    [async () => ({ ok: true, status: 200, text: async () => '<html>Grafana</html>' }), /did not answer with JSON: give the base URL of its Prometheus API/],
  ];
  for (const [answer, words] of answers) {
    let auth;
    sherlogFetch = async (url, init) => { auth = init.headers.Authorization; return answer(); };
    assert.match((await call('settings:test', payload)).error, words);
    assert.equal(auth, 'Bearer kept');
  }
});

test('a kept token goes only to the host it was saved for: another address tested, searched or saved never gets it', async (t) => {
  quiet(t);
  answering(ADMIN);
  const config = { queries: { latency_ms: 'a', error_rate: 'b', cpu_pct: 'c', memory_mb: 'd' } };
  const [mine, other] = ['https://prom.example.com', 'https://collector.other-host.example'];
  const sent = [];
  sherlogFetch = async (url, init) => { sent.push([new URL(url).host, init.headers.Authorization]); return { ok: false, status: 401, text: async () => 'Unauthorized' }; };
  await call('settings:save', { url: mine, config, token: 'kept', lokiUrl: 'https://loki.example.com', lokiQuery: '{service="$service"}', lokiToken: 'kept-logs' });
  assert.deepEqual([secrets.get('source-token'), secrets.get('logs-token')], ['kept', 'kept-logs']);
  for (const resolver of ['settings:test', 'settings:graph']) await call(resolver, { url: other, config });
  assert.ok(sent.length > 0);
  assert.deepEqual(sent.filter(([, auth]) => auth), [], 'another host is asked with no token');
  await call('settings:test', { url: `${mine}/api/prom`, config }); // the same host, another path: its own token
  assert.deepEqual(sent.at(-1), ['prom.example.com', 'Bearer kept']);
  // saved to another host with no token typed, the kept one goes: a run never sends it there
  await call('settings:save', { url: other, config, lokiUrl: 'https://loki.other-host.example', lokiQuery: '{service="$service"}' });
  assert.deepEqual([secrets.get('source-token'), secrets.get('logs-token')], [undefined, undefined]);
  assert.equal((await call('settings:get')).hasToken, false);
  await call('settings:save', { url: other, config, token: 'theirs' });
  await call('settings:save', { url: `${other}/prometheus`, config }); // the same host again: kept
  assert.equal(secrets.get('source-token'), 'theirs');
});

// --- who may have Sherlog write ---------------------------------------------------------------------------------------

const CANT_EDIT = (key) => `Only people who can edit ${key} in Jira can do this. Ask a Jira admin for the Edit work items permission.`;

test('every panel action that writes is refused to a person who cannot edit the work item, before anything is written', async (t) => {
  quiet(t);
  const awaiting = { ...DONE, rollbackKey: 'INC-5', end: 1700 };
  store.set('run:INC-1', awaiting);
  store.set('source', { url: 'https://prom.example.com', config: { queries: { latency_ms: 'q' } }, demo: false });
  const before = structuredClone([...store]);
  const asked = answering();
  lacking.add('EDIT_ISSUES INC-1');
  const [refused, error] = [{ refused: CANT_EDIT('INC-1') }, { error: CANT_EDIT('INC-1') }];
  assert.deepEqual(await call('start', { kind: 'sample' }), refused);
  assert.deepEqual(await call('feedback', { right: true }), refused);
  assert.deepEqual(await call('rollback'), error);
  assert.deepEqual(await call('verifyFix'), error);
  assert.deepEqual(await call('pir', { spaceId: '100' }), error);
  assert.deepEqual(await call('signoff', { reason: 'Rolled back by hand and watched the graphs settle.' }), error);
  assert.deepEqual([...store], before); // nothing kept
  assert.deepEqual([pushed.length, asked.length], [0, 0]); // nothing queued, nothing asked of Jira or Confluence
  assert.deepEqual(await call('get'), awaiting); // what they can see is still theirs to read
  assert.equal((await call('start', { kind: 'sample' }, 'INC-2')).phase, 'queued'); // a work item they can edit
});

test('a demo incident is filed only in a project where the person can create work items', async (t) => {
  quiet(t);
  const asked = answering(['createmeta', () => ok({ issueTypes: [{ id: '10', name: 'Task' }] })],
    ['/rest/api/3/issue', () => ok({ key: 'DEV-1' }, 201)]);
  lacking.add('CREATE_ISSUES OPS');
  assert.deepEqual(await call('demo:create', { project: 'OPS' }), { error: "You can't create work items in OPS. Pick a project where you can." });
  assert.deepEqual([asked.length, pushed.length, store.size], [0, 0, 0]); // nothing filed, queued or counted
  assert.equal((await call('demo:create', { project: 'DEV' })).key, 'DEV-1');
  assert.equal(pushed.length, 1);
});

test('when Jira cannot be asked for the permission, the panel and Rovo say so and write nothing', async (t) => {
  quiet(t);
  t.mock.method(lacking, 'has', () => { throw new Error('socket hang up'); });
  const said = 'Sherlog could not check your permission on INC-1. Try again in a minute.';
  assert.deepEqual(await call('start', { kind: 'sample' }), { refused: said });
  assert.deepEqual(await call('rollback'), { error: said });
  assert.equal(await index.sampleAction({ issueKey: 'INC-1' }), said);
  assert.deepEqual([pushed.length, store.size], [0, 0]);
  assert.equal(console.error.mock.calls.at(-1).arguments[0], 'sherlog permission check failed');
});

// --- the rollback request and the fix check ---------------------------------------------------------------------------

test('a rollback request is filed once, only for a finished answer, and says why when Jira will not take it', async (t) => {
  quiet(t);
  const types = (list) => ['createmeta', () => ok({ issueTypes: list })];
  const issue = ['fields=summary,project', () => ok({ fields: { summary: 'Errors', project: { key: 'INC' } } })];
  const filing = (status) => ['/rest/api/3/issue', (opts) => (opts.method === 'POST' ? ok({ key: 'INC-9' }, status) : ok({}))];
  const ask = async (run, ...routes) => {
    store.set('run:INC-4', run);
    const asked = answering(...routes);
    return { said: await call('rollback', {}, 'INC-4'), asked, rollbackKey: store.get('run:INC-4').rollbackKey };
  };
  const already = await ask({ ...DONE, rollbackKey: 'INC-8' });
  assert.deepEqual([already.said, already.asked.length], [{ key: 'INC-8' }, 0]);
  assert.match((await ask({ ...DONE, verdict: { answer: null, escalation: 'confidence 60% is below 80%', causes: [] } })).said.error, /Only a finished, verified answer/);
  assert.equal((await ask(DONE, ['fields=summary,project', () => ok({}, 404)])).said.error, 'Jira answered 404 for INC-4.');
  assert.match((await ask(DONE, issue, ['createmeta', () => ok({}, 403)])).said.error, /cannot create work items in INC/);
  const refused = await ask(DONE, issue, types([{ id: '2', name: 'Task' }]), filing(400));
  assert.deepEqual([refused.said.error, refused.rollbackKey], ['Jira refused the request (400).', undefined]);
  const unlinked = await ask(DONE, issue, types([{ id: '2', name: 'Task' }]), ['issueLink', () => ok({}, 404)], filing(201));
  assert.deepEqual([unlinked.said, unlinked.rollbackKey], [{ key: 'INC-9', type: 'Task' }, 'INC-9']); // filed, though the link failed
  assert.match(unlinked.asked.find((a) => a.method === 'POST').body.fields.summary, /^Roll back cache: root cause of INC-4 \(Sherlog\)$/);
  jira = async () => { throw new Error('network'); };
  store.set('run:INC-4', DONE);
  assert.equal((await call('rollback', {}, 'INC-4')).error, 'The request could not be filed. Try again in a minute.');
});

test('the fix check needs a rollback request and a connected store, and a failure never marks the fix checked', async (t) => {
  quiet(t);
  store.set('run:INC-4', DONE);
  assert.match((await call('verifyFix', {}, 'INC-4')).error, /^Request the rollback first/);
  store.set('run:INC-4', { ...DONE, rollbackKey: 'INC-5', end: 1700 });
  assert.match((await call('verifyFix', {}, 'INC-4')).error, /^Connect your monitoring first/);
  store.set('source', { url: 'https://prom.example.com', config: { queries: { latency_ms: 'q' } }, demo: false });
  sherlogFetch = async () => ok({ error: 'too many requests' }, 429);
  assert.equal((await call('verifyFix', {}, 'INC-4')).error, 'Your monitoring store answered 429.');
  sherlogFetch = async () => { throw new Error('socket hang up'); };
  assert.match((await call('verifyFix', {}, 'INC-4')).error, /^Sherlog could not reach your monitoring store/);
  const read = store.get.bind(store);
  const down = t.mock.method(store, 'get', () => { throw new Error('storage unavailable'); }); // the app's own storage fails
  assert.equal((await call('verifyFix', {}, 'INC-4')).error, 'The fix could not be checked. Try again in a minute.');
  down.mock.restore();
  assert.equal(read('run:INC-4').fixCheck, undefined);
});

test("a demo incident's fix check runs in the app, whatever the network says, and its replay keeps no readings", async (t) => {
  quiet(t);
  const end = 1765000000; // the demo store's outage then: email failing (src/demo-store.js)
  const reading = { service: 'email', metric: 'error_rate', normal: 0.002, before: [0.002] };
  store.set('run:INC-4', { ...DONE, verdict: { answer: 'email', causes: [] }, rollbackKey: 'INC-5', end, demo: true, reading });
  sherlogFetch = async () => { throw new Error('socket hang up'); };
  const { fixCheck, reading: kept } = await call('verifyFix', {}, 'INC-4');
  assert.deepEqual([fixCheck.cleared, fixCheck.method, fixCheck.service], [true, 'replay', 'email']);
  assert.deepEqual(kept, reading); // the chart's line after a rollback comes from a team's own store only
});

// --- one run, several writers: none writes over what another kept meanwhile ----------------------------------------

test("what a person does as the verdict appears is kept: the run's last saves do not write over it", async (t) => {
  quiet(t);
  queued('INC-2', 'R', 'sample');
  llm = modelNaming('cache');
  // the verdict is already on the panel while its comment is being posted: the team's word arrives in that moment
  answering(['/comment', async () => {
    await call('feedback', { right: true }, 'INC-2');
    return ok({}, 201);
  }]);
  await index.runJob(job('INC-2', 'R', { kind: 'sample' }));
  const run = store.get('run:INC-2');
  assert.deepEqual([run.phase, run.commented, run.feedback?.right], ['done', true, true]);
});

test('a step that takes seconds keeps what another wrote meanwhile: the review a fix check, the rollback request the team\'s word', async (t) => {
  quiet(t);
  const PAGE = { id: '7', _links: { base: 'https://acme.atlassian.net/wiki', webui: '/spaces/OPS/pages/7' } };
  store.set('run:INC-4', { ...DONE, verdict: { answer: 'email', causes: [] }, rollbackKey: 'INC-5', end: 1765000000, demo: true });
  // the request is moved to done, and its fix check kept, while Confluence is still writing the review's page
  answering(['/wiki/api/v2/pages', async () => {
    await call('verifyFix', {}, 'INC-4');
    return ok(PAGE);
  }]);
  assert.equal((await call('pir', { spaceId: '5' }, 'INC-4')).url, 'https://acme.atlassian.net/wiki/spaces/OPS/pages/7');
  const reviewed = store.get('run:INC-4');
  assert.deepEqual([reviewed.fixCheck?.cleared, reviewed.pirUrl], [true, 'https://acme.atlassian.net/wiki/spaces/OPS/pages/7']);

  store.set('run:INC-6', DONE);
  answering(['fields=summary,project', () => ok({ fields: { summary: 'Errors', project: { key: 'INC' } } })],
    ['createmeta', () => ok({ issueTypes: [{ id: '2', name: 'Task' }] })], ['issueLink', () => ok({}, 201)],
    ['/rest/api/3/issue', async (opts) => { // a teammate says the verdict is right while Jira files the request
      if (opts.method !== 'POST') return ok({});
      await call('feedback', { right: true }, 'INC-6');
      return ok({ key: 'INC-9' }, 201);
    }]);
  assert.equal((await call('rollback', {}, 'INC-6')).key, 'INC-9');
  assert.deepEqual([store.get('run:INC-6').rollbackKey, store.get('run:INC-6').feedback?.right], ['INC-9', true]);
});

test('a rollback request that another click finished filing between this click\'s read and its claim is not filed again', async () => {
  store.set('run:INC-6', DONE);
  let filed = 0;
  answering(['/rest/api/3/issue', (opts) => (opts.method === 'POST' ? ok({ key: `INC-${9 + (filed += 1)}` }, 201) : ok({}))]);
  const set = store.set.bind(store);
  store.set = (key, value) => { // the other click keeps its request and lets its claim go just before this one claims
    if (key === 'rollback-filing:INC-6') set('run:INC-6', { ...DONE, rollbackKey: 'INC-10' });
    return set(key, value);
  };
  try {
    assert.deepEqual(await call('rollback', {}, 'INC-6'), { key: 'INC-10' });
  } finally {
    store.set = set;
  }
  assert.equal(filed, 0);
  assert.equal(store.has('rollback-filing:INC-6'), false);
});

test('a rollback request asked for twice at the same moment is filed once', async (t) => {
  quiet(t);
  store.set('run:INC-6', DONE);
  let filed = 0;
  answering(['fields=summary,project', () => ok({ fields: { summary: 'Errors', project: { key: 'INC' } } })],
    ['createmeta', () => ok({ issueTypes: [{ id: '2', name: 'Task' }] })], ['issueLink', () => ok({}, 201)],
    ['/rest/api/3/issue', (opts) => (opts.method === 'POST' ? ok({ key: `INC-${9 + (filed += 1)}` }, 201) : ok({}))]);
  const [first, second] = await Promise.all([call('rollback', {}, 'INC-6'), call('rollback', {}, 'INC-6')]);
  assert.equal(filed, 1);
  assert.deepEqual([first, second, store.get('run:INC-6').rollbackKey], [{ key: 'INC-10', type: 'Task' }, { key: 'INC-10' }, 'INC-10']);
  assert.equal(store.has('rollback-filing:INC-6'), false); // the claim is let go once the request is kept
});

test('a review asked for twice at the same moment is written once, and both get its link', async (t) => {
  quiet(t);
  store.set('run:INC-4', { ...DONE, verdict: { answer: 'email', causes: [] } });
  let written = 0;
  answering(['/wiki/api/v2/pages', () => {
    written += 1;
    return ok({ id: String(6 + written), _links: { base: 'https://acme.atlassian.net/wiki', webui: `/spaces/OPS/pages/${6 + written}` } });
  }]);
  const [first, second] = await Promise.all([call('pir', { spaceId: '5' }, 'INC-4'), call('pir', { spaceId: '5' }, 'INC-4')]);
  assert.equal(written, 1);
  assert.deepEqual([first.url, second.url, store.get('run:INC-4').pirUrl], Array(3).fill('https://acme.atlassian.net/wiki/spaces/OPS/pages/7'));
  assert.equal(store.has('review-writing:INC-4'), false); // the claim is let go once the link is kept
});

test("a team's fix is checked on their own store: the incident's minutes and the last ten, read with their token", async (t) => {
  quiet(t);
  const demo = JSON.parse(readFileSync(new URL('./fixtures/engine-parity.json', import.meta.url), 'utf8')).stores['demo-store'];
  store.set('source', { url: 'https://prom.example.com', config: { queries: demo.queries }, demo: false });
  secrets.set('source-token', 'grafana-user:pass');
  let healthyNow = true;
  const auths = new Set();
  sherlogFetch = async (url, init) => {
    auths.add(init.headers.Authorization);
    const params = new URL(url).searchParams;
    const answer = demo.answers[params.get('query')];
    if (Number(params.get('end')) < demo.end + 60) return ok(answer); // the incident's own 10 minutes
    // the last 10 minutes: every reading steady at the mean of its healthy first minutes, or at the outage's last value
    const start = Number(params.get('start'));
    const healthy = (values) => values.slice(0, 60).reduce((sum, [, v]) => sum + Number(v), 0) / 60;
    const level = (values) => (healthyNow ? healthy(values) : values.at(-1)[1]);
    return ok({ ...answer, data: { ...answer.data, result: answer.data.result.map((r) => ({ ...r,
      values: Array.from({ length: 123 }, (_, i) => [start + 5 * i, level(r.values)]) })) } });
  };
  const comments = answering(['/comment', () => ok({}, 403)]); // the comments are refused: the check still stands
  const run = { ...DONE, verdict: { answer: 'email', causes: [] }, rollbackKey: 'INC-5', end: demo.end };
  store.set('run:INC-4', run);
  const { fixCheck } = await call('verifyFix', {}, 'INC-4');
  assert.deepEqual([fixCheck.cleared, fixCheck.service, fixCheck.method, fixCheck.stillAbnormal], [true, 'email', 'monitoring', []]);
  assert.deepEqual(store.get('run:INC-4').fixCheck, fixCheck);
  assert.deepEqual([...auths], [`Basic ${Buffer.from('grafana-user:pass').toString('base64')}`]);
  assert.deepEqual(comments.filter((c) => c.path.endsWith('/comment')).map((c) => c.path.split('/')[5]), ['INC-4', 'INC-5']);
  assert.match(JSON.stringify(comments.find((c) => c.path.endsWith('/comment')).body), /After the team rolled back email, every reading is back/);

  healthyNow = false;
  store.set('run:INC-4', run);
  const again = (await call('verifyFix', {}, 'INC-4')).fixCheck;
  assert.equal(again.cleared, false);
  assert.ok(again.stillAbnormal.length > 0 && again.stillAbnormal.length <= 8, `${again.stillAbnormal}`);
  assert.ok(again.stillAbnormal.every((reading) => /^[a-z-]+ (latency_ms|error_rate|cpu|memory)$/.test(reading)), `${again.stillAbnormal}`);
});

// --- the triggers and the demo incident when Jira or the queue says no -------------------------------------------------

test("a new incident still starts its run when Jira cannot be asked for its labels, and a start that fails is logged, not thrown", async (t) => {
  quiet(t);
  store.set('source', { url: 'https://prom.example.com', auto: true, demo: false });
  answering(['fields=issuetype,labels', () => ok({}, 500)]);
  const created = (key) => ({ issue: { key, fields: { issuetype: { name: 'Incident' } } } }); // the event left the labels out
  await index.onIssueCreated(created('INC-7'), { cloudId: 'c1' });
  assert.deepEqual(pushed.map((p) => [p.body.issueKey, p.body.request.kind]), [['INC-7', 'monitoring']]);
  queueDown = true;
  await index.onIssueCreated(created('INC-8'), { cloudId: 'c1' });
  assert.equal(pushed.length, 1);
  assert.equal(console.error.mock.calls.at(-1).arguments[0], 'sherlog automatic monitoring run not started');
  // the site's share for the hour used up: the incident is told why nothing started, and what to click then
  queueDown = false;
  const hour = new Date().toISOString().slice(0, 13);
  store.set('usage/site', { hour, hourRuns: 20, day: hour.slice(0, 10), dayRuns: 20, version: 9 });
  const asked = answering(['fields=issuetype,labels', () => ok({}, 500)], ['/comment', () => ok({}, 201)]);
  await index.onIssueCreated(created('INC-9'), { cloudId: 'c1' });
  assert.equal(pushed.length, 1);
  const said = asked.filter((a) => a.path.endsWith('/comment') && a.method === 'POST');
  assert.deepEqual(said.map((a) => a.path.split('/')[5]), ['INC-9']);
  assert.match(JSON.stringify(said[0].body), /did not investigate this incident by itself: This site has used its 20 Sherlog investigations for this hour/);
  // storage failing as a relabelled item is looked at: logged, never thrown, so the same update's fix check is not lost
  const read = store.get.bind(store);
  store.get = (key) => { if (key === 'source') throw new Error('storage down'); return read(key); };
  try {
    await index.onIssueUpdated({ issue: { key: 'INC-10', fields: { issuetype: { name: 'Incident' } } }, changelog: { items: [{ field: 'labels' }] } }, { cloudId: 'c1' });
  } finally {
    store.get = read;
  }
  assert.equal(console.error.mock.calls.at(-1).arguments[1].message, 'storage down');
});

test('Create a demo incident says why when the site is over its share, the person cannot create there, or Jira fails', async (t) => {
  quiet(t);
  const hour = new Date().toISOString().slice(0, 13);
  store.set('usage', { hour, hourRuns: 20, day: hour.slice(0, 10), dayRuns: 20 });
  const asked = answering();
  assert.match((await call('demo:create', { project: 'OPS' })).error, /used its 20 Sherlog investigations for this hour/);
  assert.equal(asked.length, 0); // refused before any work item is filed
  store.clear();
  answering(['createmeta', () => ok({}, 403)]);
  assert.equal((await call('demo:create', { project: 'OPS' })).error, "You can't create work items in OPS. Pick a project where you can.");
  // filed, but its type and labels cannot be read back: the work item is named, with why its run did not start
  answering(['createmeta', () => ok({ issueTypes: [{ id: '10', name: 'Task' }] })], ['fields=issuetype,labels', () => ok({}, 500)],
    ['/rest/api/3/issue', () => ok({ key: 'OPS-1' }, 201)]);
  assert.deepEqual(await call('demo:create', { project: 'OPS' }),
    { key: 'OPS-1', summary: '[Demo] Shoppers see slow pages and failed orders', refused: 'Jira answered 500 for OPS-1.' });
  queueDown = true;
  answering(['createmeta', () => ok({ issueTypes: [{ id: '10', name: 'Task' }] })], ['/rest/api/3/issue', () => ok({ key: 'OPS-2' }, 201)]);
  assert.equal((await call('demo:create', { project: 'OPS' })).refused, 'Sherlog could not start this investigation just now. Try again in a minute.');
  assert.equal(pushed.length, 0);
  jira = async () => { throw new Error('network'); };
  assert.equal((await call('demo:create', { project: 'OPS' })).error, 'The demo incident could not be created. Try again in a minute.');
  assert.equal((await call('demo:projects')).error, 'Your projects could not be read. Try again in a minute.');
  answering(['project/search', () => ok({}, 403)]);
  assert.equal((await call('demo:projects')).error, 'Jira answered 403 for your projects.');
});

// --- an optional Loki beside a team's store ---------------------------------------------------------------------------

const LOKI_SETTINGS = { url: 'https://prom.example.com', lokiUrl: 'https://logs.example.com', lokiQuery: '{service_name="$service"}',
  config: { queries: { latency_ms: 'a', error_rate: 'b', cpu_pct: 'c', memory_mb: 'd' } } };
const PARITY_DEMO = JSON.parse(readFileSync(new URL('./fixtures/engine-parity.json', import.meta.url), 'utf8')).stores['demo-store'];
const streamsOf = (result) => ok({ status: 'success', data: { resultType: 'streams', result } });

test("a Loki is kept with the store, its token as a secret of its own, and both go when it is taken out", async () => {
  answering(ADMIN);
  assert.deepEqual(await call('settings:save', { ...LOKI_SETTINGS, token: 'prom', lokiToken: '42:glc_loki' }), { saved: true, demo: false });
  assert.deepEqual(store.get('source').loki, { url: 'https://logs.example.com', query: '{service_name="$service"}' });
  assert.deepEqual([secrets.get('source-token'), secrets.get('logs-token')], ['prom', '42:glc_loki']);
  assert.equal(JSON.stringify(store.get('source')).includes('glc_loki'), false);
  const shown = await call('settings:get');
  assert.deepEqual([shown.lokiUrl, shown.lokiQuery, shown.hasLokiToken], ['https://logs.example.com', '{service_name="$service"}', true]);
  await call('settings:save', LOKI_SETTINGS); // saved again with the token field left empty
  assert.equal(secrets.get('logs-token'), '42:glc_loki');
  await call('settings:save', { ...LOKI_SETTINGS, clearLokiToken: true });
  assert.equal(secrets.has('logs-token'), false);
  secrets.set('logs-token', '42:glc_loki');
  assert.match((await call('settings:save', { ...LOKI_SETTINGS, lokiQuery: '{app="cart"}' })).error, /^Give the LogQL with \$service/);
  assert.equal(secrets.get('logs-token'), '42:glc_loki'); // a refused save changes nothing
  await call('settings:save', { ...LOKI_SETTINGS, lokiUrl: '' });
  assert.equal('loki' in store.get('source'), false);
  assert.equal(secrets.has('logs-token'), false);
  assert.deepEqual([(await call('settings:get')).lokiUrl, (await call('settings:get')).hasLokiToken], ['', false]);
});

test("testing a store with a Loki reads a few services' logs with Loki's own token, and says what Loki answered in words an admin can act on", async (t) => {
  quiet(t);
  answering(ADMIN);
  t.mock.method(Date, 'now', () => PARITY_DEMO.end * 1000);
  secrets.set('logs-token', 'kept-loki');
  const payload = { ...LOKI_SETTINGS, config: { queries: PARITY_DEMO.queries } };
  store.set('source', { url: payload.url, loki: { url: payload.lokiUrl } }); // the addresses the tokens were saved for
  const line = [[String(BigInt(PARITY_DEMO.end) * 1_000_000_000n), 'ERROR timeout calling email']];
  const PARSE_ERROR = 'parse error at line 1, col 16: syntax error: unexpected IDENTIFIER'; // 66 characters
  const answers = [
    // the same line for each service asked: the first three of the shop's
    [async () => streamsOf([{ stream: { service_name: 'any' }, values: line }]), { lines: 3, services: ['frontend', 'recommend', 'checkout'] }],
    [async () => { throw new Error('getaddrinfo ENOTFOUND'); }, { error: "Sherlog could not reach Loki. A Jira admin saves its URL in Sherlog settings and approves the connection Atlassian asks about; Loki must be reachable from the internet." }],
    [async () => ({ ok: false, status: 401, text: async () => 'no org id' }), { error: 'Loki answered 401: check its token in Sherlog settings.' }],
    [async () => ({ ok: false, status: 403, text: async () => '' }), { error: 'Loki answered 403: check its token in Sherlog settings.' }],
    // Loki's own words about the LogQL, the first 200 characters of them
    [async () => ({ ok: false, status: 400, text: async () => `${PARSE_ERROR}${' x'.repeat(200)}\n` }),
      { error: `Loki answered 400: ${PARSE_ERROR}${' x'.repeat((200 - PARSE_ERROR.length) / 2)}.` }],
    [async () => ({ ok: false, status: 400, text: async () => ' ' }), { error: 'Loki answered 400.' }],
    [async () => ({ ok: false, status: 502, text: async () => 'Bad Gateway' }), { error: 'Loki answered 502.' }],
    [async () => ({ ok: true, status: 200, text: async () => 'x'.repeat(5_000_001) }), { error: "Loki's answer for one service is too large: narrow its LogQL in Sherlog settings." }],
    [async () => ({ ok: true, status: 200, text: async () => '<html>Grafana</html>' }), { error: "Loki did not answer with JSON: give Loki's base URL in Sherlog settings." }],
  ];
  for (const [loki, logs] of answers) {
    const auths = [];
    sherlogFetch = async (url, init) => {
      if (!url.startsWith('https://logs.example.com/loki/api/v1/query_range?')) return ok(url.includes('/labels') ? { status: 'success', data: [] } : PARITY_DEMO.answers[new URL(url).searchParams.get('query')]);
      auths.push(init.headers.Authorization);
      return loki();
    };
    const tested = await call('settings:test', payload);
    assert.equal(tested.services.length, 11);
    assert.deepEqual(tested.logs, logs);
    assert.ok(auths.length && auths.every((a) => a === 'Bearer kept-loki'));
  }
  // a token typed on the page is the one used; the store's own failure means no logs are asked for
  const auths = [];
  sherlogFetch = async (url, init) => {
    if (url.startsWith('https://logs.example.com/')) { auths.push(init.headers.Authorization); return streamsOf([]); }
    return ok(url.includes('/labels') ? { status: 'success', data: [] } : PARITY_DEMO.answers[new URL(url).searchParams.get('query')]);
  };
  assert.deepEqual((await call('settings:test', { ...payload, lokiToken: '42:typed' })).logs, { lines: 0, services: ['frontend', 'recommend', 'checkout'] });
  assert.deepEqual([...new Set(auths)], [`Basic ${Buffer.from('42:typed').toString('base64')}`]);
  sherlogFetch = async (url) => (url.includes('/labels') ? ok({ status: 'success', data: [] }) : ok({}, 500));
  const broken = await call('settings:test', payload);
  assert.deepEqual([broken.error, 'logs' in broken], ['Your monitoring store answered 500.', false]);
});

test("a run from a team's store reads its Loki with Loki's own token; a Loki that fails leaves the run on metrics, and the comment says so", async (t) => {
  quiet(t);
  store.set('source', { url: 'https://prom.example.com', config: { queries: PARITY_DEMO.queries, calls: CALLS }, demo: false, auto: true,
    loki: { url: 'https://logs.example.com', query: '{service_name="$service"}' } });
  secrets.set('source-token', 'prom-token');
  secrets.set('logs-token', '42:glc_loki');
  const auths = new Map();
  let loki = async () => ({ ok: false, status: 401, text: async () => 'Unauthorized' });
  sherlogFetch = async (url, init) => {
    const host = new URL(url).host;
    auths.set(host, init.headers.Authorization);
    if (host === 'logs.example.com') return loki();
    const query = new URL(url).searchParams.get('query');
    return ok(PARITY_DEMO.answers[query] ?? { status: 'success', data: { resultType: 'vector', result: [] } }); // no deploy found
  };
  const asked = answering();
  for (const [id, words] of [['R1', 'not read, so this verdict rests on the metrics alone. Loki answered 401: check its token in Sherlog settings.'],
    ['R2', 'read from Loki, with no warning or error line from any service up to just after the alarm.']]) {
    llm = modelNaming('email', 'error_rate');
    queued('INC-3', id, 'monitoring');
    await index.runJob(job('INC-3', id, { kind: 'monitoring', end: PARITY_DEMO.end }));
    const run = store.get('run:INC-3');
    assert.deepEqual([run.phase, run.verdict.answer], ['done', 'email']);
    const comment = JSON.stringify(asked.filter((a) => a.path.endsWith('/comment')).at(-1).body);
    assert.ok(comment.includes(JSON.stringify(words)), comment);
    loki = async () => streamsOf([]);
  }
  assert.deepEqual(store.get('run:INC-3').logs, { read: true, lines: 0, services: 0 });
  assert.deepEqual(Object.fromEntries(auths), { 'prom.example.com': 'Bearer prom-token', 'logs.example.com': `Basic ${Buffer.from('42:glc_loki').toString('base64')}` });
});
