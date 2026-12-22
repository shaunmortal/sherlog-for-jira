// The Forge glue in src/index.js, with Forge's storage, queue, resolver and Jira API replaced by small fakes:
// queueing and de-duplication, a superseded run never writing over a newer one, run history, the admin check,
// the dashboard showing only issues the viewer can see, the rollback request's fallback, the incident trigger.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Filter, FilterConditions, Sort, entityStore, mypermissions, queryIn, route, setIn } from './forge-fakes.js';
import { RUNS_PER_DAY, RUNS_PER_HOUR } from '../src/limits.js';

const store = new Map();
const conflicts = []; // the writes Forge's entity store refused: races a start lost
const lacking = new Set(); // the Jira permissions on work items and projects the person asking does not hold
const secrets = new Map();
const pushed = [];
let queueDown = null;
const defs = {};
let jira = async () => ({ ok: true, status: 200, json: async () => ({}) });
let twg = async () => ({ ok: true, status: 200, json: async () => ({ data: {} }) }); // Teamwork Graph, as the person
let sherlogFetch = async () => { throw new Error('no network in tests'); };
let llm = async () => { throw new Error('no model in tests'); };

mock.module('@forge/kvs', {
  namedExports: {
    kvs: {
      get: async (k) => store.get(k),
      set: setIn(store),
      delete: async (k) => { store.delete(k); },
      ...entityStore(store, conflicts),
      getSecret: async (k) => secrets.get(k),
      setSecret: async (k, v) => { secrets.set(k, v); },
      deleteSecret: async (k) => { secrets.delete(k); },
      query: queryIn(store),
    },
    WhereConditions: { beginsWith: (prefix) => ({ prefix }) },
    Filter,
    FilterConditions,
    Sort,
  },
});
mock.module('@forge/llm', { namedExports: { list: async () => null, chat: (...a) => llm(...a) } });
mock.module('@forge/events', { namedExports: {
  Queue: class {
    async push(e) {
      if (queueDown) throw queueDown;
      pushed.push(e);
    }
  },
  InvocationError: class { constructor(retryOptions) { this.retryOptions = retryOptions; } },
  InvocationErrorCode: { FUNCTION_UPSTREAM_RATE_LIMITED: 'FUNCTION_UPSTREAM_RATE_LIMITED' },
} });
mock.module('@forge/resolver', {
  defaultExport: class { define(name, fn) { defs[name] = fn; } getDefinitions() { return defs; } },
});
mock.module('@forge/api', {
  defaultExport: {
    // the third argument says who asked, for the tests that care
    asUser: () => ({ requestJira: (p, o) => mypermissions(p, lacking) ?? jira(p, o, 'user'), requestConfluence: (p, o) => jira(p, o, 'user'),
      requestTeamworkGraph: (q, v) => twg(q, v) }),
    asApp: () => ({ requestJira: (p, o) => jira(p, o, 'app') }),
  },
  namedExports: {
    fetch: (...a) => sherlogFetch(...a),
    route,
  },
});

const index = await import('../src/index.js');
const { NOT_QUEUED } = await import('../src/start.js');
const call = (name, payload = {}, issue = 'INC-1') => defs[name]({ payload, context: { cloudId: 'c1', extension: { issue: { key: issue } } } });
const ok = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });

beforeEach(() => {
  store.clear(); secrets.clear(); lacking.clear(); pushed.length = 0; conflicts.length = 0;
  jira = async () => ok({});
  twg = async () => ok({ data: {} });
  sherlogFetch = async () => { throw new Error('no network in tests'); };
  llm = async () => { throw new Error('no model in tests'); };
});

test('a start is queued once; a second start while it runs is refused', async (t) => {
  const first = await call('start', { kind: 'sample' });
  assert.equal(first.phase, 'queued');
  assert.equal(pushed.length, 1);
  const again = await call('start', { kind: 'sample' });
  assert.match(again.refused, /already working/);
  assert.equal(pushed.length, 1);
  // the queue refuses a run: it is kept as failed, never as one in the queue that nobody will do
  const logged = t.mock.method(console, 'error', () => {});
  queueDown = new Error('queue down');
  t.after(() => { queueDown = null; });
  assert.deepEqual(await call('start', { kind: 'sample' }, 'INC-8'), { refused: NOT_QUEUED }); // said in plain words, not the queue's
  assert.deepEqual([store.get('run:INC-8').phase, store.get('run:INC-8').error], ['failed', NOT_QUEUED]);
  assert.deepEqual(logged.mock.calls[0].arguments, ['sherlog run not queued', 'INC-8', queueDown]);
  queueDown = null;
  assert.equal((await call('start', { kind: 'sample' }, 'INC-8')).phase, 'queued'); // so the next start is not held up
});

test("each run is queued with its work item's concurrency key, so one issue's jobs never run side by side", async () => {
  await call('start', { kind: 'sample' }, 'INC-7');
  assert.deepEqual(pushed[0].concurrency, { key: 'INC-7', limit: 1 });
  assert.equal(pushed[0].body.issueKey, 'INC-7');
});

test('a finished run moves to the history when a new one starts, so nothing found before is lost', async () => {
  store.set('run:INC-1', { phase: 'done', kind: 'monitoring', updatedAt: 1, verdict: { answer: 'cache', causes: [] },
    fixCheck: { cleared: true }, feedback: { right: true }, pirUrl: 'https://x/p' });
  await call('start', { kind: 'sample' });
  const history = await call('history');
  assert.equal(history.length, 1);
  assert.equal(history[0].verdict.answer, 'cache');
  assert.equal(history[0].pirUrl, 'https://x/p');
  assert.deepEqual(history[0].feedback, { right: true });
});

test("a verdict the resolve gate or the deploy guard holds on is not replaced by a new run; after a sign-off on it, or its fix check, it is", async () => {
  const held = { phase: 'done', kind: 'monitoring', requestId: 'R1', updatedAt: 1, verdict: { answer: 'cache', causes: [] } };
  const refusedOn = async (request) => {
    const state = await call('start', request);
    assert.match(state.refused, /^Sherlog named cache as the root cause here and has not seen a fix work yet, so that verdict stays: a new run would let this incident be resolved, and cache deployed, with no fix check\. Verify the fix, or choose Resolve without the fix check, in the Sherlog panel\. Then investigate again\.$/);
    assert.equal(state.verdict.answer, 'cache', 'the panel keeps the verdict it shows');
  };
  jira = workItems({ 'INC-1': { issuetype: { id: '10', name: 'Task' }, labels: [] } });
  // nothing on this site acts on the hold (no gate, no deploy guard): investigating again replaces the verdict
  store.set('run:INC-1', held);
  store.set('gate:installed', { projectKey: 'OPS', issueTypes: ['10'] }); // Sherlog's gate, on another project
  store.set('gate-refused:INC-1', 'R0'); // a gate added by hand refused to resolve it on the run before this one
  assert.equal((await call('start', { kind: 'monitoring' })).phase, 'queued');
  assert.equal(pushed.length, 1);
  pushed.length = 0;
  store.delete('history:INC-1');
  store.delete('usage/site');
  // each of these acts on it: the deploy guard set up, Sherlog's gate covering the work item, and a gate added by
  // hand that has refused to resolve the incident on this verdict
  for (const [key, value] of [['deploy-guard', { secretAt: 1 }], ['gate:installed', { projectKey: 'INC', issueTypes: ['10'] }], ['gate-refused:INC-1', 'R1']]) {
    const before = store.get(key);
    store.set('run:INC-1', held);
    store.set(key, value);
    for (const request of [{ kind: 'sample' }, { kind: 'monitoring' }, { kind: 'moriarty' }]) await refusedOn(request);
    if (before === undefined) store.delete(key); else store.set(key, before);
  }
  store.set('deploy-guard', { secretAt: 1 });
  store.set('signoff:INC-1', { requestId: 'R0', reason: 'given on the run before this one' });
  await refusedOn({ kind: 'monitoring' });
  assert.equal(pushed.length, 0);
  assert.deepEqual(store.get('run:INC-1'), held);
  assert.equal(store.get('history:INC-1'), undefined);
  assert.equal(store.get('usage/site'), undefined); // a refusal costs none of the site's share

  store.set('signoff:INC-1', { requestId: 'R1', reason: 'the vendor fixed it on their side' });
  assert.equal((await call('start', { kind: 'monitoring' })).phase, 'queued');
  store.set('run:INC-1', { ...held, fixCheck: { cleared: true } });
  store.delete('signoff:INC-1');
  assert.equal((await call('start', { kind: 'monitoring' })).phase, 'queued');
  // Sherlog's demo store is nobody's system: its verdict is replaced freely, as a demo on a work item always was
  store.set('run:INC-1', { ...held, demo: true });
  assert.equal((await call('start', { kind: 'sample' })).phase, 'queued');
  assert.equal(pushed.length, 3);
});

test('a repeated queue delivery is ignored, and a run replaced by a newer one never writes over it', async () => {
  store.set('run:INC-1', { phase: 'queued', kind: 'sample', requestId: 'A', updatedAt: Date.now() });
  llm = async () => {
    store.set('run:INC-1', { phase: 'queued', kind: 'sample', requestId: 'B', updatedAt: Date.now() }); // a newer run
    throw new Error('Sherlog unreachable');
  };
  await index.runJob({ body: { issueKey: 'INC-1', cloudId: 'c1', requestId: 'A', request: { kind: 'sample' } } });
  assert.equal(store.get('run:INC-1').requestId, 'B');
  assert.equal(store.get('run:INC-1').phase, 'queued');
  await index.runJob({ body: { issueKey: 'INC-1', cloudId: 'c1', requestId: 'A', request: { kind: 'sample' } } });
  assert.equal(store.get('run:INC-1').requestId, 'B'); // the old delivery again: skipped
});

test("while Atlassian's Claude stays busy the run goes back on the queue, then fails plainly; never a verdict", async (t) => {
  t.mock.method(Math, 'random', () => 0); // no waiting between the quick retries
  llm = async () => { throw Object.assign(new Error('slow down'), { status: 429 }); };
  const posted = [];
  jira = async (path, opts = {}) => {
    if (String(path).endsWith('/comment')) posted.push(opts);
    return ok({}, 201);
  };
  store.set('run:INC-9', { phase: 'queued', kind: 'sample', requestId: 'Q', startedAt: 1, updatedAt: Date.now() });
  const again = await index.runJob({ body: { issueKey: 'INC-9', cloudId: 'c1', requestId: 'Q', request: { kind: 'sample' } } });
  assert.equal(again.retryOptions.retryAfter, 60);
  assert.equal(again.retryOptions.retryReason, 'FUNCTION_UPSTREAM_RATE_LIMITED');
  assert.deepEqual(store.get('run:INC-9').retry, { attempt: 2, of: 4, wait: 60 });
  assert.equal(store.get('run:INC-9').phase, 'queued');
  const last = await index.runJob({ body: { issueKey: 'INC-9', cloudId: 'c1', requestId: 'Q', request: { kind: 'sample' } },
    retryContext: { retryCount: 3 } });
  assert.equal(last, undefined);
  assert.equal(store.get('run:INC-9').phase, 'failed');
  assert.match(store.get('run:INC-9').error, /rate limit/);
  assert.equal(posted.length, 0);
  // a run on the demo store stays one while it waits and after it fails: nothing then calls it "your monitoring"
  store.set('run:INC-8', { phase: 'queued', kind: 'monitoring', demo: true, requestId: 'D', startedAt: 1, updatedAt: Date.now() });
  const onDemoStore = (retryCount) => ({ body: { issueKey: 'INC-8', cloudId: 'c1', requestId: 'D',
    request: { kind: 'monitoring', demoStore: true, end: Date.now() / 1000 } }, retryContext: { retryCount } });
  await index.runJob(onDemoStore(0));
  assert.deepEqual([store.get('run:INC-8').phase, store.get('run:INC-8').demo], ['queued', true]);
  await index.runJob(onDemoStore(3));
  assert.deepEqual([store.get('run:INC-8').phase, store.get('run:INC-8').demo], ['failed', true]);
});

test('only a Jira admin can change the monitoring settings, and the token is kept as a secret', async () => {
  const admin = (yes) => async (path) => (String(path).includes('mypermissions')
    ? ok({ permissions: { ADMINISTER: { havePermission: yes } } }) : ok({}));
  jira = admin(false);
  assert.match((await call('settings:save', { url: 'https://sherlog-jade.vercel.app/demo/prometheus' })).error, /admin/);
  assert.equal(store.get('source'), undefined);
  jira = admin(true);
  const saved = await call('settings:save', { url: 'https://prom.example.com', token: 's3cret',
    config: { queries: { latency_ms: 'a', error_rate: 'b', cpu_pct: 'c', memory_mb: 'd' } } });
  assert.equal(saved.saved, true);
  assert.equal(store.get('source').url, 'https://prom.example.com');
  assert.equal(secrets.get('source-token'), 's3cret');
  assert.equal(JSON.stringify(store.get('source')).includes('s3cret'), false);
  assert.equal((await call('settings:get')).hasToken, true);
});

test("the dashboard lists only the runs on issues the viewer's own Jira search returns", async () => {
  store.set('run:INC-1', { phase: 'done', kind: 'sample', updatedAt: 2, verdict: { answer: 'cache', causes: [] } });
  store.set('run:SEC-9', { phase: 'done', kind: 'sample', updatedAt: 3, verdict: { answer: 'db', causes: [] } });
  jira = async (path) => (String(path).includes('search/jql') ? ok({ issues: [{ key: 'INC-1', fields: { summary: ' Checkout slow ' } }] }) : ok({}));
  const { runs } = await call('dashboard');
  assert.deepEqual(runs.map((r) => r.issueKey), ['INC-1']);
  assert.equal(runs[0].summary, 'Checkout slow');
});

const FILLED = 'run-times:filled'; // set once the runs kept before the index have their rows
/** A finished sample run on `key`, kept at `at`, with its row in the index the dashboard reads newest first. */
function keptAt(key, at) {
  store.set(`run:${key}`, { phase: 'done', kind: 'sample', updatedAt: at, verdict: { answer: 'cache', causes: [] } });
  store.set(`run-times/${key}`, { updatedAt: at });
}
const searched = []; // the issue keys of each Jira search seesAll answered
/** Jira's search answering that the viewer sees every issue asked about, created an hour before 1 Dec 2026. */
const seesAll = (path) => {
  const keys = decodeURIComponent(String(path)).match(/key in \(([^)]*)\)/)?.[1].split(',') ?? [];
  searched.push(keys);
  return ok({ issues: keys.map((key) => ({ key, fields: { summary: key, created: '2026-11-30T23:00:00.000+0000' } })) });
};

test('on a busy site the dashboard lists the newest 300 runs by time, whatever order their keys sort in', async (t) => {
  store.set(FILLED, { runs: 0 });
  // 350 runs: the oldest have the keys that sort first, so a read in key order would list them
  for (let i = 0; i < 350; i += 1) keptAt(`AAA-${String(i).padStart(3, '0')}`, 1_000 + i);
  jira = async (path) => seesAll(path);
  const { kvs } = await import('@forge/kvs');
  const batches = t.mock.method(kvs, 'batchGet');
  const scans = t.mock.method(kvs, 'query');
  const pages = t.mock.method(kvs, 'entity');
  searched.length = 0;

  const { runs } = await call('dashboard');

  assert.equal(runs.length, 300);
  assert.deepEqual([runs[0].issueKey, runs.at(-1).issueKey], ['AAA-349', 'AAA-050']);
  assert.ok(runs.every((r, i) => i === 0 || runs[i - 1].updatedAt > r.updatedAt), 'newest first');
  // bounded whatever the site's size: 3 pages of the index, 12 batch reads of 25 runs, and no scan of every run
  assert.equal(pages.mock.callCount(), 3);
  assert.equal(batches.mock.callCount(), 12);
  assert.equal(scans.mock.callCount(), 0);
  // and Jira is searched 50 issues at a time
  assert.deepEqual(searched.map((keys) => keys.length), [50, 50, 50, 50, 50, 50]);
  assert.equal(runs[0].created, Date.parse('2026-11-30T23:00:00.000Z'));
});

test('runs kept before the index get their rows once, on the first read after the update', async (t) => {
  store.set('run:ZED-1', { phase: 'done', kind: 'sample', updatedAt: 5_000, verdict: { answer: 'db', causes: [] } });
  store.set('run:ABC-1', { phase: 'done', kind: 'sample', updatedAt: 9_000, verdict: { answer: 'cache', causes: [] } });
  store.set('run:ABC-2', { phase: 'queued', kind: 'sample' }); // no time kept: listed last
  jira = async (path) => seesAll(path);
  const { kvs } = await import('@forge/kvs');
  const scans = t.mock.method(kvs, 'query');

  assert.deepEqual((await call('dashboard')).runs.map((r) => r.issueKey), ['ABC-1', 'ZED-1', 'ABC-2']);
  assert.deepEqual([store.get('run-times/ZED-1'), store.get('run-times/ABC-1'), store.get('run-times/ABC-2')],
    [{ updatedAt: 5 }, { updatedAt: 9 }, { updatedAt: 0 }]); // whole seconds: Forge's integer attribute is 32-bit
  assert.equal(store.get(FILLED).runs, 3);
  await call('dashboard');
  assert.equal(scans.mock.callCount(), 1, 'never scanned again');
});

test('the one-time fill pages through the runs kept before the index, up to its bound, and logs what storage refused', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  for (let i = 0; i < 2_050; i += 1) store.set(`run:OLD-${i}`, { phase: 'done', kind: 'sample', updatedAt: i, verdict: { answer: 'db', causes: [] } });
  jira = async (path) => seesAll(path);
  const { kvs } = await import('@forge/kvs');
  const real = kvs.batchSet;
  let refused = false;
  t.mock.method(kvs, 'batchSet', async (items) => { // storage refuses the very first row, keeps the rest
    if (refused) return real(items);
    refused = true;
    await real(items.slice(1));
    return { successfulKeys: [], failedKeys: [{ key: items[0].key, error: { code: 'TOO_MANY' } }] };
  });
  const scans = t.mock.method(kvs, 'query');

  await call('dashboard');

  assert.equal(store.get(FILLED).runs, 2_000); // 20 pages of 100, then it stops
  assert.equal([...store.keys()].filter((k) => k.startsWith('run-times/')).length, 1_999, 'each page its own runs, but the one refused');
  assert.equal(scans.mock.callCount(), 20);
  assert.deepEqual(logged.mock.calls[0].arguments, ['sherlog run times not kept', ['OLD-0: TOO_MANY']]);
});

test('a run storage could not read is logged and left out, and the rest are listed', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  store.set(FILLED, { runs: 0 });
  keptAt('INC-1', 2);
  keptAt('INC-2', 1);
  jira = async (path) => seesAll(path);
  const { kvs } = await import('@forge/kvs');
  const real = kvs.batchGet;
  store.set('run-times/INC-3', { updatedAt: 3 }); // a row whose run is gone
  t.mock.method(kvs, 'batchGet', async (items) => {
    const got = await real(items);
    return { successfulKeys: [...got.successfulKeys.filter((r) => r.key !== 'run:INC-2'), { key: 'run:INC-3' }],
      failedKeys: [{ key: 'run:INC-2', error: { code: 'BUSY' } }] };
  });
  assert.deepEqual((await call('dashboard')).runs.map((r) => r.issueKey), ['INC-1']);
  assert.deepEqual(logged.mock.calls[0].arguments, ['sherlog runs not read', ['run:INC-2: BUSY']]);
});

test("the runs' own times order them, should a row in the index lag behind its run", async () => {
  store.set(FILLED, { runs: 0 });
  keptAt('INC-1', 5);
  keptAt('INC-2', 2);
  store.set('run-times/INC-1', { updatedAt: 1 }); // older than its run
  jira = async (path) => seesAll(path);
  assert.deepEqual((await call('dashboard')).runs.map((r) => r.issueKey), ['INC-1', 'INC-2']);
});

// --- the dashboard gadget: the same runs' figures, for one project or every project ---------------------------------

/** Jira's search as the viewer sees it: every issue asked about, each in an open status but those in `resolved`. */
const withStatus = (resolved = []) => (path) => {
  const keys = decodeURIComponent(String(path)).match(/key in \(([^)]*)\)/)?.[1].split(',') ?? [];
  return ok({ issues: keys.map((key) => ({ key, fields: { summary: key, created: '2026-11-30T23:00:00.000+0000',
    status: { name: resolved.includes(key) ? 'Resolved' : 'In Progress', statusCategory: { key: resolved.includes(key) ? 'done' : 'indeterminate' } } } })) });
};
/** A finished answer from the team's monitoring on `key`, kept at `at`, with its row in the index. */
function answeredAt(key, at, extra = {}) {
  store.set(`run:${key}`, { phase: 'done', kind: 'monitoring', updatedAt: at, verdict: { answer: 'payment', causes: [{ service: 'payment', confidence: 0.9 }] }, ...extra });
  store.set(`run-times/${key}`, { updatedAt: at });
}

test("the gadget gives the dashboard's figures for the project picked, and its open incidents waiting on a fix check", async () => {
  store.set(FILLED, { runs: 0 });
  answeredAt('INC-1', 6); // waiting on its fix check, open
  answeredAt('INC-2', 5); // waiting, but resolved in Jira
  answeredAt('INC-3', 4, { fixCheck: { cleared: true } }); // its fix verified
  answeredAt('INC-5', 3, { fixCheck: { cleared: false, partly: true } }); // only the symptoms stopped: still waiting
  answeredAt('OPS-1', 2); // another project's
  keptAt('INC-4', 1); // a sample: no monitoring to read again
  const asked = [];
  jira = async (path, opts, as) => { asked.push({ path: decodeURIComponent(String(path)), as }); return withStatus(['INC-2'])(path); };

  const got = await call('gadget', { project: 'INC' });

  assert.deepEqual([got.project, got.waiting, got.more, got.finished], ['INC', ['INC-1', 'INC-5'], 0, 5]);
  assert.deepEqual(got.tiles, [
    { label: 'Accuracy here', value: '1 of 1 right', brief: 'Too few to say yet: under 10 judged' },
    { label: 'Incident to verdict (median)', value: 'No incidents timed yet', brief: 'From creation in Jira to the verdict' },
    { label: 'Handed to a person', value: '0 of 5', brief: 'Named the cause on its own in 5' },
    { label: 'Fixes verified', value: '1 of 2', brief: "After the team's rollback" },
  ]);
  // asked as the person looking, with each issue's status: the open check the deploy guard makes
  assert.deepEqual(asked.map((a) => a.as), ['user']);
  assert.match(asked[0].path, /&fields=summary,created,status&/);
  // every project when none is picked
  assert.deepEqual((await call('gadget', {})).waiting, ['INC-1', 'INC-5', 'OPS-1']);
  assert.deepEqual((await call('gadget', { project: null })).finished, 6);
});

test('the gadget lists at most 10 incidents waiting on a fix check, newest first, and counts the rest', async () => {
  store.set(FILLED, { runs: 0 });
  for (let i = 1; i <= 12; i += 1) answeredAt(`INC-${i}`, i);
  jira = async (path) => withStatus()(path);
  const got = await call('gadget', { project: 'INC' });
  assert.deepEqual([got.waiting, got.more], [['INC-12', 'INC-11', 'INC-10', 'INC-9', 'INC-8', 'INC-7', 'INC-6', 'INC-5', 'INC-4', 'INC-3'], 2]);
});

test('the gadget refuses a project Jira could not have, and says when its investigations cannot be read', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  let asked = 0;
  jira = async () => { asked += 1; return ok({}); };
  for (const project of ['inc', 'INC-1', 'I', 7, '']) {
    assert.deepEqual(await call('gadget', { project }), { error: 'This gadget names no project Jira has. Edit it to pick one.' }, String(project));
  }
  assert.equal(asked, 0);
  store.set(FILLED, { runs: 0 });
  answeredAt('INC-1', 1);
  jira = async () => ok({}, 503);
  assert.deepEqual(await call('gadget', { project: 'INC' }), { error: 'Sherlog could not read its investigations right now. Try again in a minute.' });
  assert.match(String(logged.mock.calls[0].arguments[1]), /Jira search answered 503/);
});

test("the gadget's edit view lists the projects the person can view, as them", async (t) => {
  t.mock.method(console, 'error', () => {});
  let asked;
  jira = async (path, opts, as) => {
    asked = { path: String(path), as };
    return ok({ values: [{ id: '1', key: 'INC', name: 'Incidents' }, { id: '2', key: 'OPS', name: 'Operations' }] });
  };
  assert.deepEqual((await call('gadget:projects')).projects, [{ label: 'Incidents (INC)', value: 'INC' }, { label: 'Operations (OPS)', value: 'OPS' }]);
  assert.deepEqual(asked, { path: '/rest/api/3/project/search?action=view&orderBy=name&maxResults=50', as: 'user' });
  jira = async () => ok({}, 403);
  assert.deepEqual(await call('gadget:projects'), { error: 'Jira answered 403 for your projects.' });
  jira = async () => { throw new Error('socket hang up'); };
  assert.deepEqual(await call('gadget:projects'), { error: 'Your projects could not be read. Try again in a minute.' });
});

test('a run is kept with its time in the index, in one write, from its start to its verdict', async (t) => {
  const at = Date.parse('2026-12-05T09:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: at });
  await call('start', { kind: 'sample' });
  assert.deepEqual(store.get('run-times/INC-1'), { updatedAt: Math.floor(at / 1000) }); // whole seconds, as Forge's 32-bit integer takes
  assert.equal(store.get('run:INC-1').updatedAt, at);
});

test('a rollback request falls back to a Task when the Change type refuses a plain request, and is linked', async () => {
  store.set('run:INC-4', { phase: 'done', kind: 'monitoring', demo: true, updatedAt: 1,
    verdict: { answer: 'checkout', causes: [{ service: 'checkout', confidence: 0.85, verified: true }] } });
  const posted = [];
  jira = async (path, opts = {}) => {
    const p = String(path);
    if (p.includes('fields=summary,project')) return ok({ fields: { summary: 'Errors', project: { key: 'INC' } } });
    if (p.includes('createmeta')) return ok({ issueTypes: [{ id: '1', name: '[System] Change' }, { id: '2', name: 'Task' }] });
    if (p.endsWith('/rest/api/3/issue') && opts.method === 'POST') {
      const body = JSON.parse(opts.body);
      posted.push(body.fields.issuetype.id);
      return body.fields.issuetype.id === '1' ? ok({ errors: { customfield: 'required' } }, 400) : ok({ key: 'INC-9' }, 201);
    }
    if (p.includes('issueLink')) return ok({}, 201);
    return ok({});
  };
  const filed = await call('rollback', {}, 'INC-4');
  assert.deepEqual(posted, ['1', '2']);
  assert.equal(filed.key, 'INC-9');
  assert.equal(store.get('run:INC-4').rollbackKey, 'INC-9');
});

test("the deploy and pull request Teamwork Graph shows the person: in the panel's answer and the rollback request they file, never stored", async () => {
  const began = 1765000000;
  const run = { phase: 'done', kind: 'monitoring', demo: false, end: began + 300, began, updatedAt: 1, requestId: 'R',
    verdict: { answer: 'payment', causes: [{ service: 'payment', confidence: 0.9, verified: true }] } };
  store.set('run:INC-4', run);
  const filed = [];
  jira = async (path, opts = {}) => {
    const p = String(path);
    if (p.startsWith('/rest/api/3/search/jql')) return ok({ issues: [{ id: '10041', key: 'DEV-41', fields: { summary: 'Pool size' } }], isLast: true });
    if (p.includes('fields=summary,project')) return ok({ fields: { summary: 'Orders failing', project: { key: 'INC' } } });
    if (p.includes('createmeta')) return ok({ issueTypes: [{ id: '2', name: 'Task' }] });
    if (p.endsWith('/rest/api/3/issue') && opts.method === 'POST') {
      filed.push(JSON.parse(opts.body).fields.description);
      return ok({ key: 'INC-9' }, 201);
    }
    return ok({}, 201);
  };
  const asked = [];
  twg = async (query, variables) => {
    asked.push(variables.id);
    const field = query.includes('LinkedExternalDeployments') ? 'jiraWorkItemLinkedExternalDeployments' : 'jiraWorkItemLinkedExternalPullRequests';
    const node = field === 'jiraWorkItemLinkedExternalDeployments'
      ? { __typename: 'ExternalDeployment', id: 'ari:d/1', displayName: 'Deploy to production #212', url: 'https://github.com/acme/payment/actions/runs/9',
        state: 'SUCCESSFUL', lastUpdatedAt: new Date((began - 420) * 1000).toISOString(), environment: { type: 'PRODUCTION' }, pipeline: { displayName: 'Deploy' } }
      : { __typename: 'ExternalPullRequest', id: 'ari:p/1', displayId: '128', title: 'Raise the pool size', url: 'https://github.com/acme/payment/pull/128',
        status: 'MERGED', lastUpdatedAt: new Date((began - 1200) * 1000).toISOString(), author: { name: 'Ana Lee' } };
    return ok({ data: { [field]: { edges: [{ cursor: '0', node }], pageInfo: { hasNextPage: false, endCursor: '0' } } } });
  };
  const shown = await call('graphDeploy', {}, 'INC-4');
  assert.equal(shown.pr.number, '128');
  assert.deepEqual(asked, ['ari:cloud:jira:c1:issue/10041', 'ari:cloud:jira:c1:issue/10041']); // the site the panel is on
  assert.deepEqual(store.get('run:INC-4'), run); // asked as the person, so nothing of it is kept
  assert.equal((await call('rollback', {}, 'INC-4')).key, 'INC-9');
  const said = JSON.stringify(filed[0]);
  assert.ok(said.includes('"text":"PR #128","marks":[{"type":"link","attrs":{"href":"https://github.com/acme/payment/pull/128"}}]'));
  assert.ok(said.includes('Raise the pool size\\" (acme/payment, Ana Lee, deployed 7 minutes before the outage began)'));
  assert.equal(store.get('run:INC-4').rollbackKey, 'INC-9');
  // a site whose Teamwork Graph answers nothing: the panel is answered null, and the request is filed as before
  twg = async () => ok({ data: { jiraWorkItemLinkedExternalDeployments: { edges: [], pageInfo: { hasNextPage: false, endCursor: null } } } });
  assert.equal(await call('graphDeploy', {}, 'INC-4'), null);
  store.set('run:INC-5', run);
  assert.equal((await call('rollback', {}, 'INC-5')).key, 'INC-9');
  assert.ok(!JSON.stringify(filed[1]).includes('Deployed: '));
});

test('a new incident is investigated from monitoring only when a store is connected and automatic runs are on', async () => {
  const created = { issue: { key: 'INC-7', fields: { issuetype: { name: '[System] Incident' } } } };
  await index.onIssueCreated(created, { cloudId: 'c1' });
  assert.equal(pushed.length, 0); // nothing connected yet
  store.set('source', { url: 'https://sherlog-jade.vercel.app/demo/prometheus', auto: true, demo: true });
  await index.onIssueCreated({ issue: { key: 'INC-8', fields: { issuetype: { name: 'Story' } } } }, { cloudId: 'c1' });
  assert.equal(pushed.length, 0); // not an incident
  await index.onIssueCreated(created, { cloudId: 'c1' });
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].body.request.kind, 'monitoring');
  // a Story labelled incident later is investigated as a new incident is; the label added again starts nothing twice,
  // and an update that changed neither its type nor its labels is left alone
  const relabelled = { issue: { key: 'INC-8', fields: { issuetype: { name: 'Story' }, labels: ['incident'] } },
    changelog: { items: [{ fieldId: 'labels', toString: 'incident' }] } };
  await index.onIssueUpdated({ ...relabelled, changelog: { items: [{ fieldId: 'summary' }] } }, { cloudId: 'c1' });
  assert.equal(pushed.length, 1);
  await index.onIssueUpdated(relabelled, { cloudId: 'c1' });
  await index.onIssueUpdated(relabelled, { cloudId: 'c1' });
  assert.deepEqual(pushed.map((p) => p.body.issueKey), ['INC-7', 'INC-8']);
});

test("a new incident's run starts from the store's own firing alert, and the panel and the comment say so", async () => {
  const fixtures = JSON.parse((await import('node:fs')).readFileSync(new URL('./fixtures/engine-parity.json', import.meta.url), 'utf8'));
  const demo = fixtures.stores['demo-store'];
  const activeAt = demo.end - 300; // filed 6 minutes after the alert went active
  store.set('source', { url: 'https://prom.example.com', config: { queries: demo.queries }, auto: true, demo: false });
  secrets.set('source-token', 't0k');
  const asked = [];
  sherlogFetch = async (url, init) => {
    asked.push({ url, auth: init?.headers?.Authorization });
    const answer = url.endsWith('/api/v1/alerts')
      ? { status: 'success', data: { alerts: [{ labels: { alertname: 'HighErrorRate', severity: 'page' }, state: 'firing', activeAt: new Date(activeAt * 1000).toISOString() }] } }
      : demo.answers[new URL(url).searchParams.get('query')];
    return { ok: true, status: 200, text: async () => JSON.stringify(answer) };
  };
  const script = [
    [{ id: 'a', type: 'function', function: { name: 'get_metric', arguments: '{"service":"email","metric":"error_rate"}' } }],
    [{ id: 'b', type: 'function', function: { name: 'submit_ranking', arguments: JSON.stringify({ causes: [{ service: 'email', fault_type: 'errors', reason: 'r', confidence: 0.9, evidence: ['c1'] }], ticket_note: 'n', customer_update: 'u' }) } }],
  ];
  llm = async () => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: script.shift() } }] });
  const posted = [];
  jira = async (path, opts = {}) => {
    if (String(path).endsWith('/comment') && opts.method === 'POST') posted.push(JSON.parse(opts.body));
    return ok({}, 201);
  };
  const realNow = Date.now;
  Date.now = () => (demo.end + 60) * 1000;
  try {
    await index.onIssueCreated({ issue: { key: 'INC-7', fields: { issuetype: { name: 'Incident' }, labels: [] } } }, { cloudId: 'c1' });
    await index.runJob(pushed[0]);
  } finally {
    Date.now = realNow;
  }
  const run = store.get('run:INC-7');
  assert.equal(run.phase, 'done', run.error);
  assert.deepEqual(store.get('run-times/INC-7'), { updatedAt: Math.floor(run.updatedAt / 1000) }); // the verdict's time, kept with it, in whole seconds
  assert.equal(run.end, demo.end); // 5 minutes after the alert's start, not the moment the incident was filed
  assert.deepEqual(run.onset, { source: 'alert', alert: 'HighErrorRate', at: activeAt, guard: 0 });
  assert.equal(run.verdict.answer, 'email');
  assert.equal(asked[0].url, 'https://prom.example.com/api/v1/alerts');
  assert.ok(asked.every((a) => a.auth === 'Bearer t0k'));
  const said = `Start taken from your alert HighErrorRate, active since ${new Date(activeAt * 1000).toISOString().slice(11, 16)} UTC.`;
  assert.ok(JSON.stringify(posted[0].body).includes(said));
});

test('verifying the fix replays the demo outage in the app, keeps the answer, and says so on the incident and the rollback request', async () => {
  // the demo store's outage at 1765000000 is email failing (src/demo-store.js)
  store.set('run:INC-4', { phase: 'done', kind: 'monitoring', demo: true, end: 1765000000, updatedAt: 1, rollbackKey: 'INC-5',
    verdict: { answer: 'email', causes: [] } });
  store.set('source', { url: 'https://sherlog-jade.vercel.app/demo/prometheus', demo: true, auto: true });
  const commented = [];
  jira = async (path, opts = {}) => {
    if (String(path).endsWith('/comment') && opts.method === 'POST') commented.push([String(path).split('/')[5], opts.body]);
    return ok({}, 201);
  };
  const { fixCheck } = await call('verifyFix', {}, 'INC-4');
  assert.deepEqual([fixCheck.cleared, fixCheck.method, fixCheck.stillAbnormal], [true, 'replay', []]);
  assert.equal(store.get('run:INC-4').fixCheck.cleared, true);
  assert.deepEqual(commented.map(([key]) => key), ['INC-4', 'INC-5']);
  assert.ok(commented.every(([, body]) => body.includes('Sherlog replayed the outage with email rolled back, and it stopped. On your own store, this check reads the store again after your rollback.')));
  store.set('run:INC-6', { phase: 'done', kind: 'sample', verdict: { answer: 'cache', causes: [] }, rollbackKey: 'INC-7' });
  assert.match((await call('verifyFix', {}, 'INC-6')).error, /monitoring/);
  store.set('run:INC-8', { phase: 'done', kind: 'monitoring', verdict: { answer: 'db', causes: [] }, rollbackKey: 'INC-9' });
  assert.match((await call('verifyFix', {}, 'INC-8')).error, /older than the fix check/); // no stored moment: no guessing
});

test('asked through Rovo when the incident started, Sherlog reads from 5 minutes before then', async () => {
  store.set('source', { url: 'https://sherlog-jade.vercel.app/demo/prometheus', auto: true, demo: true });
  jira = async () => ok({ key: 'INC-1', fields: { summary: 'Slow checkout' } });
  const said = await index.monitoringAction({ issueKey: 'INC-1', startedMinutesAgo: 30 }, { cloudId: 'c1' });
  assert.match(said, /5 minutes before it started/);
  const end = pushed[0].body.request.end;
  assert.ok(Math.abs(end - (Date.now() / 1000 - 25 * 60)) < 5, `read up to ${end}`);
});

test('a fix check never writes over a run that started while it was checking', async () => {
  const { demoGet } = await import('../src/demo-store.js');
  const { QUERIES } = await import('./store-fakes.js');
  store.set('run:INC-4', { phase: 'done', kind: 'monitoring', end: 1765000000, updatedAt: 1, rollbackKey: 'INC-5', requestId: 'old',
    verdict: { answer: 'checkout', causes: [] } });
  store.set('source', { url: 'https://prom.example.com', config: { queries: QUERIES }, demo: false, auto: true });
  sherlogFetch = async (url) => { // a team's store, answering as the demo shop does
    store.set('run:INC-4', { phase: 'queued', kind: 'monitoring', requestId: 'new', updatedAt: Date.now() }); // clicked meanwhile
    return { ok: true, status: 200, text: async () => JSON.stringify(await demoGet(1765000000)(url)) };
  };
  assert.match((await call('verifyFix', {}, 'INC-4')).error, /new run started/);
  assert.equal(store.get('run:INC-4').requestId, 'new');
  assert.equal(store.get('run:INC-4').phase, 'queued');
});

test('the sample is investigated inside Atlassian on its Claude, and the verdict is posted as an internal comment', async () => {
  store.set('run:INC-2', { phase: 'queued', kind: 'sample', requestId: 'R', updatedAt: Date.now() });
  const script = [
    [{ id: 'a', type: 'function', function: { name: 'get_metric', arguments: '{"service":"cache","metric":"latency_ms"}' } }],
    [{ id: 'b', type: 'function', function: { name: 'submit_ranking', arguments: JSON.stringify({ causes: [{ service: 'cache', fault_type: 'latency', reason: 'r', confidence: 0.9, evidence: ['c1'] }], ticket_note: 'n', customer_update: 'u' }) } }],
  ];
  const models = [];
  llm = async (req) => {
    models.push(req.model);
    return { choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: script.shift() } }] };
  };
  sherlogFetch = async () => { throw new Error('the sample never reaches Sherlog\'s server'); };
  const posted = [];
  jira = async (path, opts = {}) => {
    if (String(path).endsWith('/comment') && opts.method === 'POST') posted.push(JSON.parse(opts.body));
    return ok({}, 201);
  };
  await index.runJob({ body: { issueKey: 'INC-2', cloudId: 'c1', requestId: 'R', request: { kind: 'sample' } } });
  const run = store.get('run:INC-2');
  assert.equal(run.phase, 'done');
  assert.equal(run.verdict.answer, 'cache');
  assert.deepEqual(models, ['claude-haiku-5-5', 'claude-haiku-5-5']);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].properties[0].value.internal, true);
});

test('a finished run is also written as the issue property sherlog.verdict, for JQL', async () => {
  const script = [
    [{ id: 'a', type: 'function', function: { name: 'get_metric', arguments: JSON.stringify({ service: 'cache', metric: 'latency_ms' }) } }],
    [{ id: 'b', type: 'function', function: { name: 'submit_ranking', arguments: JSON.stringify({ causes: [{ service: 'cache', fault_type: 'latency', reason: 'r', confidence: 0.9, evidence: ['c1'] }], ticket_note: 'n', customer_update: 'u' }) } }],
  ];
  llm = async () => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: script.shift() } }] });
  const puts = [];
  jira = async (path, opts = {}) => {
    if (String(path).includes('/properties/sherlog.verdict') && opts.method === 'PUT') puts.push(JSON.parse(opts.body));
    return ok({}, 201);
  };
  store.set('run:INC-8', { phase: 'queued', kind: 'sample', requestId: 'P', updatedAt: Date.now() });
  await index.runJob({ body: { issueKey: 'INC-8', cloudId: 'c1', requestId: 'P', request: { kind: 'sample' } } });
  assert.equal(puts.length, 1);
  assert.equal(puts[0].state, 'answered');
  assert.equal(puts[0].root, 'cache');
});

test("each site's share of investigations on Atlassian-hosted Claude is enforced when a run starts", async () => {
  const hour = new Date().toISOString().slice(0, 13);
  store.set('usage', { hour, hourRuns: 20, day: hour.slice(0, 10), dayRuns: 20 });
  const refused = await call('start', { kind: 'sample' });
  assert.match(refused.refused, /20 Sherlog investigations for this hour/);
  assert.equal(pushed.length, 0);
  assert.ok((await call('start', { kind: 'drill', service: 'payments', fault: 'latency' })).phase === 'queued'); // drills run in the lab
});

// --- the site's count, one row of Forge's custom entity store written on a condition -------------------------------

const NOW = Date.parse('2026-12-05T10:30:00Z');
const ROW = 'usage/site'; // the `usage` entity's one row, as the fake keeps it
const usageAt = (hourRuns, dayRuns, version) => ({ hour: '2026-12-05T10', hourRuns, day: '2026-12-05', dayRuns, version });
/** `n` starts at the same moment, each on its own work item, and what each answered. */
const startsAtOnce = (n) => Promise.all(Array.from({ length: n }, (_, i) => call('start', { kind: 'sample' }, `DEV-${i + 1}`)));

test('starts at the same moment each count: a write that lost the race fails, as on Forge, and counts again', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const answers = await startsAtOnce(5);
  assert.deepEqual(answers.map((a) => a.phase), Array(5).fill('queued'));
  assert.deepEqual(store.get(ROW), usageAt(5, 5, 5));
  // both races were run and lost: creating the row, and replacing it on the condition that its version is unchanged
  assert.ok(conflicts.some((c) => /exists/.test(c)) && conflicts.some((c) => /condition/.test(c)), conflicts.join('; '));
});

test("at the limit's edge, starts at the same moment get exactly what is left of the hour and of the day", async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  store.set(ROW, usageAt(RUNS_PER_HOUR - 2, 40, 9));
  let answers = await startsAtOnce(6);
  assert.equal(answers.filter((a) => a.phase === 'queued').length, 2);
  assert.ok(answers.filter((a) => !a.phase).every((a) => /20 Sherlog investigations for this hour/.test(a.refused)));
  assert.deepEqual(store.get(ROW), usageAt(RUNS_PER_HOUR, 42, 11));
  assert.ok(conflicts.length > 0);
  store.clear(); pushed.length = 0;
  store.set(ROW, usageAt(0, RUNS_PER_DAY - 1, 3));
  answers = await startsAtOnce(4);
  assert.equal(answers.filter((a) => a.phase === 'queued').length, 1);
  assert.ok(answers.filter((a) => !a.phase).every((a) => /100 Sherlog investigations for today/.test(a.refused)));
  assert.deepEqual(store.get(ROW), usageAt(1, RUNS_PER_DAY, 4));
  assert.equal(pushed.length, 1);
});

test('the count kept before the entity carries over until the first write to the row, which then decides alone', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  store.set('usage', { hour: '2026-12-05T10', hourRuns: 3, day: '2026-12-05', dayRuns: 41 }); // the plain record of before
  assert.equal((await call('start', { kind: 'sample' }, 'DEV-1')).phase, 'queued');
  assert.deepEqual(store.get(ROW), usageAt(4, 42, 1));
  store.set('usage', { hour: '2026-12-05T10', hourRuns: RUNS_PER_HOUR, day: '2026-12-05', dayRuns: 99 }); // never read again
  assert.equal((await call('start', { kind: 'sample' }, 'DEV-2')).phase, 'queued');
  assert.deepEqual(store.get(ROW), usageAt(5, 43, 2));
});

test('a start whose count cannot be written tries a bounded number of times, then says why, counting and queueing nothing', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const { kvs } = await import('@forge/kvs');
  const execute = t.mock.fn(async () => { throw new Error('Forge storage is unavailable.'); });
  t.mock.method(kvs, 'transact', () => ({ set() { return this; }, execute }));
  store.set(ROW, usageAt(1, 1, 1));
  assert.deepEqual(await call('start', { kind: 'sample' }), { refused: 'Forge storage is unavailable.' });
  assert.equal(execute.mock.callCount(), RUNS_PER_HOUR + 1); // one more than the races it could lose in an hour
  assert.deepEqual(store.get(ROW), usageAt(1, 1, 1));
  assert.equal(pushed.length, 0);
});

test("testing a team's store reads it straight from Atlassian, with its token, says what it found, and lists the labels on its series", async () => {
  jira = async (path) => (String(path).includes('mypermissions') ? ok({ permissions: { ADMINISTER: { havePermission: true } } }) : ok({}));
  const fixtures = JSON.parse((await import('node:fs')).readFileSync(new URL('./fixtures/engine-parity.json', import.meta.url), 'utf8'));
  const demo = fixtures.stores['demo-store'];
  const asked = [];
  sherlogFetch = async (url, init) => {
    asked.push({ url, auth: init?.headers?.Authorization });
    const { pathname, searchParams } = new URL(url);
    // GET /api/v1/labels as Prometheus answers it: every label name on the matched series, __name__ among them
    const query = searchParams.get('query');
    // the kinds of change a run can name as the deploy: this store has kube-state-metrics' ReplicaSets only
    const counted = (n) => ({ status: 'success', data: { resultType: 'vector', result: n ? [{ metric: {}, value: [demo.end, String(n)] }] : [] } });
    const answer = pathname.endsWith('/labels') ? { status: 'success', data: ['__name__', 'instance', 'job', 'service'] }
      : query?.startsWith('count(') ? counted(query === 'count(kube_replicaset_created)' ? 42 : 0) : demo.answers[query];
    return { ok: true, status: 200, text: async () => JSON.stringify(answer) };
  };
  const realNow = Date.now;
  Date.now = () => demo.end * 1000;
  try {
    const found = await call('settings:test', { url: 'https://prom.example.com', token: 't0k', config: { queries: demo.queries } });
    assert.equal(found.services.length, 11);
    assert.equal(found.alarm, true);
    assert.deepEqual(found.labels, ['instance', 'job', 'service']);
    assert.deepEqual(found.changes.map((c) => [c.kind, c.found]), [['replicaset', true], ['argocd', false], ['flux', false], ['helm', false]]);
  } finally {
    Date.now = realNow;
  }
  assert.equal(asked.length, 9); // the labels, the four metric queries, then whether each kind of change is there
  assert.ok(asked.every((a) => a.url.startsWith('https://prom.example.com/api/v1/') && a.auth === 'Bearer t0k'));
  const labels = new URL(asked[0].url);
  assert.equal(labels.pathname, '/api/v1/labels');
  assert.deepEqual(labels.searchParams.getAll('match[]'), Object.values(demo.queries).sort());
  assert.deepEqual([labels.searchParams.get('start'), labels.searchParams.get('end')], [String(demo.end - 3600), String(demo.end)]);
  assert.ok(asked.slice(1, 5).every((a) => a.url.startsWith('https://prom.example.com/api/v1/query_range?')));
  assert.ok(asked.slice(5).every((a) => a.url.startsWith('https://prom.example.com/api/v1/query?') && a.url.includes('count')));
});

test('a store whose queries fail still lists its labels, so the admin can pick the one the queries should group by', async (t) => {
  t.mock.method(console, 'error', () => {});
  jira = async (path) => (String(path).includes('mypermissions') ? ok({ permissions: { ADMINISTER: { havePermission: true } } }) : ok({}));
  sherlogFetch = async (url) => {
    const labels = new URL(url).pathname.endsWith('/labels');
    // the queries group by "service", but this store's series name their service in "job"
    const answer = labels ? { status: 'success', data: ['__name__', 'job'] }
      : { status: 'success', data: { resultType: 'matrix', result: [{ metric: { job: 'cart' }, values: [[1, '1']] }] } };
    return { ok: true, status: 200, text: async () => JSON.stringify(answer) };
  };
  const config = { queries: { latency_ms: 'a', error_rate: 'b', cpu_pct: 'c', memory_mb: 'd' } };
  const found = await call('settings:test', { url: 'https://prom.example.com', config });
  assert.match(found.error, /a series has no "service" label: aggregate by it/);
  assert.deepEqual(found.labels, ['job']);
  // Sherlog's demo store has fixed queries, so no labels are asked for; it is bundled in the app, so nothing is fetched
  sherlogFetch = async (url) => { throw new Error(`asked ${url}`); };
  const demo = await call('settings:test', { url: 'https://sherlog-jade.vercel.app/demo/prometheus' });
  assert.equal(demo.error, undefined);
  assert.equal('labels' in demo, false);
});

// --- demos stay off real incidents; "Create a demo incident" runs the whole loop on a practice one ----------------

/** Jira's answer for a work item's type and labels, per issue key; anything else answers as `rest` does. */
const workItems = (items, rest = async () => ok({})) => async (path, opts, as) => {
  const key = String(path).match(/\/issue\/([A-Z]+-\d+)\?fields=issuetype,labels$/)?.[1];
  return key ? ok({ fields: items[key] }) : rest(path, opts, as);
};
const DEMO_URL = 'https://sherlog-jade.vercel.app/demo/prometheus';

test('a demo never runs on a real incident, from the panel or Rovo, so its own run and comments stay', async () => {
  jira = workItems({
    'INC-1': { issuetype: { name: '[System] Incident' }, labels: [] },
    'INC-2': { issuetype: { name: 'Task' }, labels: ['Incident'] },
  }, async () => ok({ key: 'INC-1', fields: { summary: 'Checkout down' } }));
  store.set('run:INC-1', { phase: 'done', kind: 'monitoring', updatedAt: 1, verdict: { answer: 'cache', causes: [] }, fixCheck: { cleared: true } });
  for (const request of [{ kind: 'sample' }, { kind: 'moriarty' }, { kind: 'drill', service: 'payments', fault: 'latency' },
    { kind: 'monitoring', demoStore: true }]) {
    assert.match((await call('start', request, 'INC-1')).refused, /never run on a real incident.*Create a demo incident/, request.kind);
  }
  assert.match((await call('start', { kind: 'sample' }, 'INC-2')).refused, /real incident/); // labelled incident
  assert.match(await index.sampleAction({ issueKey: 'INC-1' }, { cloudId: 'c1' }), /Create a demo incident/);
  assert.equal(pushed.length, 0);
  assert.equal(store.get('run:INC-1').verdict.answer, 'cache');
  assert.equal(store.get('usage/site'), undefined); // a refusal costs none of the site's share
  assert.equal((await call('realIncident', {}, 'INC-1')).real, true);
  assert.equal((await call('start', { kind: 'monitoring', end: Date.now() / 1000 }, 'INC-1')).phase, 'queued'); // its own investigation still runs
});

test('"investigate anyway" reaches the queue for a run from monitoring only', async () => {
  jira = workItems({ 'DEV-1': { issuetype: { name: 'Task' }, labels: [] } });
  const end = Math.floor(Date.now() / 1000) - 60;
  await call('start', { kind: 'monitoring', end, anyway: true }, 'DEV-1');
  assert.deepEqual(pushed.at(-1).body.request, { kind: 'monitoring', end, anyway: true });
  store.delete('run:DEV-1');
  await call('start', { kind: 'monitoring', end, anyway: 'yes' }, 'DEV-1');
  assert.deepEqual(pushed.at(-1).body.request, { kind: 'monitoring', end });
  store.delete('run:DEV-1');
  await call('start', { kind: 'sample', anyway: true }, 'DEV-1');
  assert.deepEqual(pushed.at(-1).body.request, { kind: 'sample' });
});

test('a demo still runs on a Task, and on a demo incident', async () => {
  jira = workItems({
    'DEV-1': { issuetype: { name: 'Task' }, labels: [] },
    'OPS-3': { issuetype: { name: '[System] Incident' }, labels: ['sherlog-demo'] },
  });
  assert.equal((await call('start', { kind: 'sample' }, 'DEV-1')).phase, 'queued');
  assert.equal((await call('start', { kind: 'moriarty' }, 'OPS-3')).phase, 'queued');
  assert.equal(pushed.length, 2);
  assert.deepEqual(await call('realIncident', {}, 'DEV-1'), { real: false, practice: false });
  assert.deepEqual(await call('realIncident', {}, 'OPS-3'), { real: false, practice: true }); // a practice incident Sherlog filed
});

test('Create a demo incident files it as the person, labelled, and queues its own run from the demo store', async () => {
  const filed = [];
  const types = { OPS: [{ id: '10', name: 'Task' }, { id: '11', name: '[System] Incident' }, { id: '12', name: 'Sub-task', subtask: true }],
    DEV: [{ id: '20', name: 'Story' }, { id: '21', name: 'Task' }] };
  jira = async (path, opts = {}, as) => {
    const p = String(path);
    const project = p.match(/createmeta\/([A-Z]+)\/issuetypes/)?.[1];
    if (project) return ok({ issueTypes: types[project] });
    if (p.endsWith('/rest/api/3/issue') && opts.method === 'POST') {
      const { fields } = JSON.parse(opts.body);
      filed.push({ as, fields });
      return ok({ key: `${fields.project.key}-${filed.length}` }, 201);
    }
    const key = p.match(/\/issue\/([A-Z]+-\d+)\?fields=issuetype,labels$/)?.[1];
    if (key) return ok({ fields: { issuetype: { name: 'whatever was filed' }, labels: filed.find((f) => key.startsWith(f.fields.project.key)).fields.labels } });
    return ok({});
  };
  const made = await call('demo:create', { project: 'OPS' });
  assert.deepEqual(made, { key: 'OPS-1', summary: '[Demo] Shoppers see slow pages and failed orders' });
  assert.equal(filed[0].as, 'user');
  assert.equal(filed[0].fields.issuetype.id, '11'); // the project's Incident type
  assert.deepEqual(filed[0].fields.labels, ['sherlog-demo']);
  assert.equal(filed[0].fields.summary, '[Demo] Shoppers see slow pages and failed orders');
  assert.match(filed[0].fields.description.content[0].content[0].text, /Practice incident/);
  assert.equal(pushed.length, 1);
  const { issueKey, request } = pushed[0].body;
  assert.equal(issueKey, 'OPS-1');
  assert.equal(request.kind, 'monitoring');
  assert.equal(request.demoStore, true);
  assert.ok(Math.abs(request.end - Date.now() / 1000) < 5);
  assert.equal(store.get('run:OPS-1').by, 'automation');
  assert.equal(store.get('run:OPS-1').demo, true);
  // from a panel: that work item's project; with no Incident type there, a Task labelled incident
  assert.equal((await call('demo:create', {}, 'DEV-7')).key, 'DEV-2');
  assert.equal(filed[1].fields.issuetype.id, '21');
  assert.deepEqual(filed[1].fields.labels, ['incident', 'sherlog-demo']);
  assert.match((await call('demo:create', { project: 'ops; drop' })).error, /Pick a project/);
  assert.equal(filed.length, 2);
});

test("an Incident type with required fields of its own falls back to a Task labelled incident; the picker lists where the person can create", async () => {
  const filed = [];
  let refuseAll = false;
  jira = workItems({ 'OPS-2': { issuetype: { name: 'Task' }, labels: ['incident', 'sherlog-demo'] } }, async (path, opts = {}) => {
    const p = String(path);
    if (p.includes('createmeta')) return ok({ issueTypes: [{ id: '10', name: 'Task' }, { id: '11', name: 'Incident' }] });
    if (p.includes('project/search')) return ok({ values: [{ id: '1', key: 'OPS', name: 'Operations' }] });
    if (p.endsWith('/rest/api/3/issue') && opts.method === 'POST') {
      filed.push(JSON.parse(opts.body).fields.issuetype.id);
      return refuseAll || filed.length === 1 ? ok({ errors: { customfield_1: 'Urgency is required.' } }, 400) : ok({ key: 'OPS-2' }, 201);
    }
    return ok({});
  });
  const made = await call('demo:create', { project: 'OPS' });
  assert.equal(made.key, 'OPS-2');
  assert.deepEqual(filed, ['11', '10']);
  refuseAll = true;
  assert.match((await call('demo:create', { project: 'OPS' })).error, /Jira refused the demo incident \(400\): Urgency is required/);
  let asked;
  const rest = jira;
  jira = async (path, opts, as) => { asked = { path: String(path), as }; return rest(path, opts, as); };
  assert.deepEqual((await call('demo:projects')).projects, [{ label: 'Operations (OPS)', value: 'OPS' }]);
  assert.match(asked.path, /project\/search\?action=create/);
  assert.equal(asked.as, 'user');
});

test("a demo incident's run reads the demo store bundled in the app when no store is connected: nothing is fetched", async () => {
  const fixtures = JSON.parse((await import('node:fs')).readFileSync(new URL('./fixtures/engine-parity.json', import.meta.url), 'utf8'));
  const demo = fixtures.stores['demo-store']; // the engine's demo store at that moment: email failing
  store.set('run:OPS-1', { phase: 'queued', kind: 'monitoring', requestId: 'D', by: 'automation', demo: true, updatedAt: Date.now() });
  const asked = [];
  sherlogFetch = async (url) => {
    asked.push(url);
    throw new Error('no network in tests');
  };
  const script = [
    [{ id: 'a', type: 'function', function: { name: 'get_metric', arguments: '{"service":"email","metric":"error_rate"}' } }],
    [{ id: 'b', type: 'function', function: { name: 'submit_ranking', arguments: JSON.stringify({ causes: [{ service: 'email', fault_type: 'errors', reason: 'r', confidence: 0.9, evidence: ['c1'] }], ticket_note: 'n', customer_update: 'u' }) } }],
  ];
  llm = async () => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: script.shift() } }] });
  await index.runJob({ body: { issueKey: 'OPS-1', cloudId: 'c1', requestId: 'D', request: { kind: 'monitoring', demoStore: true, end: demo.end } } });
  const run = store.get('run:OPS-1');
  assert.equal(store.get('source'), undefined);
  assert.equal(run.phase, 'done', run.error);
  assert.equal(run.demo, true);
  assert.equal(run.verdict.answer, 'email');
  assert.deepEqual(run.truth, { root: 'email', fault: 'errors', decoy: null, aiRight: true });
  assert.equal(run.commented, true);
  assert.deepEqual(asked, []);
});

test("a demo incident's fix is checked on the demo store in the app, with no store connected: only the cause's rollback stops it", async () => {
  const asked = [];
  sherlogFetch = async (url) => {
    asked.push(url);
    throw new Error('no network in tests');
  };
  const checked = async (answer) => {
    store.set('run:OPS-1', { phase: 'done', kind: 'monitoring', demo: true, end: 1765000000, updatedAt: 1, rollbackKey: 'OPS-2',
      verdict: { answer, causes: [] } });
    return (await call('verifyFix', {}, 'OPS-1')).fixCheck;
  };
  const cause = await checked('email');
  assert.deepEqual([cause.cleared, cause.service, cause.method, cause.stillAbnormal], [true, 'email', 'replay', []]);
  const victim = await checked('checkout'); // it calls email, so its errors rose too, but it had nothing of its own to roll back
  assert.equal(victim.cleared, false);
  assert.ok(victim.stillAbnormal.includes('email error_rate'), `${victim.stillAbnormal}`);
  assert.deepEqual(asked, []);
});

test('a demo incident replays a wrong rollback: a service the outage only reached, what that showed, and nothing kept', async () => {
  const asked = [];
  sherlogFetch = async (url) => {
    asked.push(url);
    throw new Error('no network in tests');
  };
  const run = { phase: 'done', kind: 'monitoring', demo: true, end: 1765000000, updatedAt: 1, requestId: 'R1',
    verdict: { answer: 'email', causes: [], blast: { abnormal: ['email', 'checkout'], explained: ['email', 'checkout'] } } };
  store.set('run:OPS-1', run);
  const { whatIf } = await call('wrongRollback', {}, 'OPS-1');
  // checkout calls email: rolled back instead, it is still failing, and the replay points back at email
  assert.deepEqual([whatIf.cleared, whatIf.service, whatIf.method], [false, 'checkout', 'replay']);
  assert.ok(whatIf.stillAbnormal.includes('email error_rate'), `${whatIf.stillAbnormal}`);
  assert.deepEqual(whatIf.next, { back: false, next: 'email', explains: 2, of: 2 });
  // it is not the incident's fix check: the run is as it was, nothing is said on the incident, nothing leaves the app
  assert.deepEqual(store.get('run:OPS-1'), run);
  assert.deepEqual(asked, []);
  // only on a demo incident whose root cause Sherlog named, and only when the outage reached another service
  store.set('run:OPS-1', { ...run, demo: false });
  assert.match((await call('wrongRollback', {}, 'OPS-1')).error, /on a demo incident whose root cause Sherlog named/);
  store.set('run:OPS-1', { ...run, verdict: { causes: [] } });
  assert.match((await call('wrongRollback', {}, 'OPS-1')).error, /on a demo incident whose root cause Sherlog named/);
  store.set('run:OPS-1', { ...run, verdict: { answer: 'email', causes: [], blast: { abnormal: ['email'], explained: ['email'] } } });
  assert.equal((await call('wrongRollback', {}, 'OPS-1')).error, 'This outage reached no service but email, so there is no other one to roll back.');
  assert.match((await call('wrongRollback', {}, 'OPS-404')).error, /on a demo incident/);
});

test('the new-incident trigger leaves a demo incident alone, which starts its own run', async () => {
  store.set('source', { url: DEMO_URL, auto: true, demo: true });
  await index.onIssueCreated({ issue: { key: 'OPS-1', fields: { issuetype: { name: 'Incident' }, labels: ['sherlog-demo'] } } }, { cloudId: 'c1' });
  jira = workItems({ 'OPS-2': { issuetype: { name: 'Incident' }, labels: ['sherlog-demo'] }, 'OPS-3': { issuetype: { name: 'Incident' }, labels: [] } });
  await index.onIssueCreated({ issue: { key: 'OPS-2', fields: { issuetype: { name: 'Incident' } } } }, { cloudId: 'c1' }); // labels left out
  assert.equal(pushed.length, 0);
  await index.onIssueCreated({ issue: { key: 'OPS-3', fields: { issuetype: { name: 'Incident' } } } }, { cloudId: 'c1' }); // a real one
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].body.issueKey, 'OPS-3');
});

// --- the optional resolve gate: Jira's workflow validator and the sign-off from the panel -------------------------

const UNVERIFIED = { phase: 'done', kind: 'monitoring', requestId: 'R', updatedAt: 1, verdict: { answer: 'checkout', causes: [] } };
const transition = (key) => ({ issue: { id: '10003', key }, transition: { from: { id: '1' }, to: { id: '3' } }, context: { cloudId: 'c1' }, user: { accountId: 'u1' } });

test('the resolve gate reads app storage, never the issue property, and lets the transition through when it cannot', async (t) => {
  store.set('run:INC-3', UNVERIFIED);
  let askedJira = 0;
  jira = async () => { askedJira += 1; return ok({ state: 'answered', proof: 'fix_verified' }); }; // an edited property
  const refused = await index.fixGate(transition('INC-3'));
  assert.equal(refused.result, false);
  assert.match(refused.errorMessage, /named checkout/);
  assert.equal(askedJira, 0);
  store.set('run:INC-3', { ...UNVERIFIED, rollbackKey: 'INC-4', fixCheck: { cleared: true } });
  assert.deepEqual(await index.fixGate(transition('INC-3')), { result: true });
  assert.deepEqual(await index.fixGate(transition('INC-404')), { result: true }); // Sherlog has nothing to say
  t.mock.method(console, 'error', () => {});
  t.mock.method(store, 'get', () => { throw new Error('storage unavailable'); });
  assert.deepEqual(await index.fixGate(transition('INC-3')), { result: true });
});

test("a sign-off posts its reason as an internal comment in the person's name, and opens the gate for this run only", async () => {
  store.set('run:INC-3', UNVERIFIED);
  const comments = [];
  jira = async (path, opts = {}, as) => {
    if (String(path).endsWith('/comment') && opts.method === 'POST') {
      comments.push({ as, body: JSON.parse(opts.body) });
      return ok({ id: '7', author: { accountId: 'acc-123', displayName: 'Ada Lovelace' } }, 201);
    }
    return ok({});
  };
  assert.match((await call('signoff', { reason: 'too short' }, 'INC-3')).error, /at least 10 characters/);
  assert.equal(comments.length, 0);
  const { signoff } = await call('signoff', { reason: '  Rolled back by hand; the graphs are flat  ' }, 'INC-3');
  assert.equal(signoff.by, 'Ada Lovelace');
  assert.equal(signoff.reason, 'Rolled back by hand; the graphs are flat');
  assert.equal(comments[0].as, 'user');
  assert.equal(comments[0].body.properties[0].value.internal, true);
  assert.match(JSON.stringify(comments[0].body.body), /Resolved without Sherlog's fix check \(Sherlog named checkout\): Rolled back by hand/);
  assert.equal(JSON.stringify(store.get('signoff:INC-3')).includes('acc-123'), false); // no account ID kept
  assert.deepEqual(await index.fixGate(transition('INC-3')), { result: true });
  assert.equal((await call('signoff:get', {}, 'INC-3')).signoff.reason, 'Rolled back by hand; the graphs are flat');
  store.set('run:INC-3', { ...UNVERIFIED, requestId: 'R2' }); // a new verdict needs its own sign-off
  assert.equal((await index.fixGate(transition('INC-3'))).result, false);
  assert.equal((await call('signoff:get', {}, 'INC-3')).signoff, null);
});

test('a sign-off is refused when nothing waits on the fix check, and not saved when Jira refuses the comment', async (t) => {
  store.set('run:INC-6', { ...UNVERIFIED, kind: 'sample' });
  assert.match((await call('signoff', { reason: 'Rolled back by hand' }, 'INC-6')).error, /nothing to sign off/);
  store.set('run:INC-3', UNVERIFIED);
  jira = async () => ok({}, 403);
  assert.match((await call('signoff', { reason: 'Rolled back by hand' }, 'INC-3')).error, /refused the comment \(403\)/);
  t.mock.method(console, 'error', () => {});
  jira = async () => { throw new Error('network'); };
  assert.match((await call('signoff', { reason: 'Rolled back by hand' }, 'INC-3')).error, /could not be saved/);
  assert.equal(store.get('signoff:INC-3'), undefined);
});

test("the resolve gate notes when it last ran, on which work item and what it decided, and the incident's record keeps its decision; a failure to note either changes nothing", async (t) => {
  store.set('run:INC-3', UNVERIFIED);
  const before = Date.now();
  const refused = await index.fixGate(transition('INC-3'));
  assert.equal(refused.result, false);
  const seen = store.get('gate:seen');
  assert.deepEqual({ ...seen, at: undefined }, { issueKey: 'INC-3', at: undefined, result: false });
  assert.ok(seen.at >= before && seen.at <= Date.now());
  const entry = store.get('record:INC-3:1');
  assert.deepEqual([entry.type, entry.data], ['resolve-gate', { requestId: UNVERIFIED.requestId, decision: 'refuse', why: refused.errorMessage }]);
  assert.equal(store.get('gate-refused:INC-3'), UNVERIFIED.requestId, 'the verdict it refused on, so a new run does not replace it');
  assert.equal((await index.fixGate(transition('INC-3'))).result, false);
  assert.equal(store.get('record:INC-3:2'), undefined, 'asked again, the same decision is not kept twice: asking cannot fill the record');
  assert.deepEqual(await index.fixGate(transition('INC-404')), { result: true });
  assert.equal(store.get('gate-refused:INC-404'), undefined);
  assert.deepEqual({ ...store.get('gate:seen'), at: undefined }, { issueKey: 'INC-404', at: undefined, result: true });
  assert.equal(store.get('record-heads/INC-404'), undefined, 'a work item Sherlog did not answer from monitoring gets no record');
  const logged = t.mock.method(console, 'error', () => {});
  const failure = new Error('storage unavailable');
  store.set('run:INC-3', { ...UNVERIFIED, requestId: 'R2' }); // a newer verdict: its refusal is a decision not yet kept
  t.mock.method(store, 'set', () => { throw failure; });
  assert.equal((await index.fixGate(transition('INC-3'))).result, false);
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments), [['sherlog resolve gate could not note that it ran', failure],
    ['sherlog resolve gate could not note its refusal', failure], ['sherlog record: the resolve-gate entry of INC-3 was not written', failure]]);
});

test('failing closed, set by a Jira admin, the gate keeps a work item open when its record cannot be read', async (t) => {
  store.set('run:INC-3', { ...UNVERIFIED, rollbackKey: 'INC-4', fixCheck: { cleared: true } });
  const read = Map.prototype.get.bind(store);
  let unreadable = 'run:';
  t.mock.method(console, 'error', () => {});
  t.mock.method(store, 'get', (key) => { if (key.startsWith(unreadable)) throw new Error('storage unavailable'); return read(key); });
  assert.deepEqual(await index.fixGate(transition('INC-3')), { result: true }); // the default: through
  store.set('source', { url: DEMO_URL, demo: true, auto: true, gateFailsClosed: true });
  const refused = await index.fixGate(transition('INC-3'));
  assert.equal(refused.result, false);
  assert.match(refused.errorMessage, /^Sherlog could not read its record of this work item just now, and your Jira admin set its resolve gate to fail closed/);
  unreadable = ''; // its settings too: it cannot know
  assert.deepEqual(await index.fixGate(transition('INC-3')), { result: true });
});

test('under separation of duties Jira says who signed off, from the comment, so Sherlog keeps no account ID', async (t) => {
  store.set('run:INC-3', UNVERIFIED);
  store.set('source', { url: DEMO_URL, demo: true, auto: true, gateSeparateDuties: true });
  const asked = [];
  const ada = { id: '7', author: { accountId: 'acc-123', displayName: 'Ada Lovelace' } };
  let [posted, read] = [() => ok(ada, 201), () => ok(ada)];
  jira = async (path, opts = {}, as) => {
    if (String(path).endsWith('/comment') && opts.method === 'POST') return posted();
    asked.push({ path: String(path), as });
    return read();
  };
  assert.deepEqual(await call('signoff:get', {}, 'INC-3'), { signoff: null, separate: true }); // the panel says so before
  await call('signoff', { reason: 'Rolled back by hand; the graphs are flat' }, 'INC-3');
  assert.equal(store.get('signoff:INC-3').commentId, '7');
  assert.equal(JSON.stringify(store.get('signoff:INC-3')).includes('acc-123'), false);
  assert.equal((await call('signoff:get', {}, 'INC-3')).separate, true);
  const by = (accountId) => index.fixGate({ ...transition('INC-3'), user: { accountId } });
  const same = await by('acc-123');
  assert.equal(same.result, false);
  assert.match(same.errorMessage, /requires someone other than the person who signed off to resolve it/);
  assert.deepEqual(asked, [{ path: '/rest/api/3/issue/INC-3/comment/7', as: 'app' }]);
  assert.deepEqual(await by('acc-456'), { result: true });
  const unknown = /^Sherlog cannot tell who signed off on this incident/;
  read = () => ok({}, 404); // the comment deleted: Jira no longer says who signed off
  assert.match((await by('acc-456')).errorMessage, unknown);
  read = () => ok({ id: '7' }); // nor when it names no author
  assert.match((await by('acc-456')).errorMessage, unknown);
  posted = () => ok({}, 201); // a comment Jira gave no ID: nothing to ask Jira about
  await call('signoff', { reason: 'Rolled back by hand; the graphs are flat' }, 'INC-3');
  assert.deepEqual([store.get('signoff:INC-3').commentId, store.get('signoff:INC-3').by], [null, null]);
  asked.length = 0;
  assert.match((await by('acc-456')).errorMessage, unknown);
  assert.deepEqual(asked, []);
  posted = () => ok(ada, 201);
  await call('signoff', { reason: 'Rolled back by hand; the graphs are flat' }, 'INC-3');
  read = () => ok(ada);
  t.mock.method(console, 'error', () => {});
  read = () => ok({}, 500); // Jira cannot answer: a failure to read, so through unless failing closed
  assert.deepEqual(await by('acc-456'), { result: true });
  store.set('source', { url: DEMO_URL, demo: true, auto: true, gateSeparateDuties: true, gateFailsClosed: true });
  assert.match((await by('acc-456')).errorMessage, /fail closed/);
  store.set('source', { url: DEMO_URL, demo: true, auto: true }); // turned off: whoever signed off may resolve
  asked.length = 0;
  assert.deepEqual(await by('acc-123'), { result: true });
  assert.deepEqual(asked, []);
});

// --- the call graph found by itself, and which deploy to roll back (src/callgraph.js, src/deploys.js) ------------

test('"Find who calls whom" is for an admin: the approved store is read with its token, and calls come back to read, unsaved', async () => {
  const { DEMO, QUERIES, SHOP_EDGES, vector } = await import('./store-fakes.js');
  const admin = (yes) => async (path) => (String(path).includes('mypermissions')
    ? ok({ permissions: { ADMINISTER: { havePermission: yes } } }) : ok({}));
  const asked = [];
  let edges = SHOP_EDGES;
  sherlogFetch = async (url, init) => {
    asked.push({ url, auth: init?.headers?.Authorization });
    const { pathname, searchParams } = new URL(url);
    const answer = pathname.endsWith('/query_range') ? DEMO.answers[searchParams.get('query')]
      : vector(searchParams.get('query').includes('traces_service_graph') ? edges : []);
    return { ok: true, status: 200, text: async () => JSON.stringify(answer) };
  };
  const typed = { url: 'https://prom.example.com', token: 't0k', config: JSON.stringify({ queries: QUERIES, service_label: 'service' }) };
  jira = admin(false);
  assert.match((await call('settings:graph', typed)).error, /admin/);
  assert.equal(asked.length, 0);
  jira = admin(true);
  const realNow = Date.now;
  Date.now = () => DEMO.end * 1000;
  try {
    const found = await call('settings:graph', typed);
    assert.deepEqual([found.edges, found.services, found.metric], [13, 11, 'traces_service_graph_request_total']);
    assert.deepEqual(found.config.calls.checkout, ['cart', 'payment', 'shipping', 'currency', 'email']);
    assert.equal(found.config.service_label, 'service'); // what was typed is kept around the calls
    assert.equal(store.get('source'), undefined); // nothing is kept until the admin saves
    assert.equal(asked.length, 5); // the four metric queries, then one instant query
    assert.ok(asked.every((a) => a.url.startsWith('https://prom.example.com/api/v1/') && a.auth === 'Bearer t0k'));
    edges = [];
    assert.match((await call('settings:graph', typed)).why, /^No service-graph metrics in this store/);
    assert.match((await call('settings:graph', { ...typed, config: '{' })).error, /not valid JSON/);
    assert.match((await call('settings:graph', { url: 'https://sherlog-jade.vercel.app/demo/prometheus' })).why, /needs no call graph in settings/);
  } finally {
    Date.now = realNow;
  }
});

test('a demo incident says its call graph was found and which deploy to roll back: in the comment, to Rovo and in the rollback request', async () => {
  const { DEMO } = await import('./store-fakes.js');
  store.set('run:OPS-2', { phase: 'queued', kind: 'monitoring', requestId: 'D', by: 'automation', demo: true, updatedAt: Date.now() });
  const asked = [];
  sherlogFetch = async (url) => { // the demo store is bundled in the app: the whole loop asks no host
    asked.push(url);
    throw new Error('no network in tests');
  };
  const script = [
    [{ id: 'a', type: 'function', function: { name: 'get_metric', arguments: '{"service":"email","metric":"error_rate"}' } }],
    [{ id: 'b', type: 'function', function: { name: 'submit_ranking', arguments: JSON.stringify({ causes: [{ service: 'email', fault_type: 'errors', reason: 'r', confidence: 0.9, evidence: ['c1'] }], ticket_note: 'n', customer_update: 'u' }) } }],
  ];
  llm = async () => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: script.shift() } }] });
  const comments = [];
  const filed = [];
  jira = async (path, opts = {}) => {
    const p = String(path);
    if (p.endsWith('/comment') && opts.method === 'POST') comments.push(JSON.stringify(JSON.parse(opts.body).body));
    if (p.includes('fields=summary,project')) return ok({ fields: { summary: 'Checkout is failing', project: { key: 'OPS' } } });
    if (p.includes('createmeta')) return ok({ issueTypes: [{ id: '2', name: 'Task' }] });
    if (p.endsWith('/rest/api/3/issue') && opts.method === 'POST') {
      filed.push(JSON.stringify(JSON.parse(opts.body).fields.description));
      return ok({ key: 'OPS-3' }, 201);
    }
    return ok({}, 201);
  };
  await index.runJob({ body: { issueKey: 'OPS-2', cloudId: 'c1', requestId: 'D', request: { kind: 'monitoring', demoStore: true, end: DEMO.end } } });
  const run = store.get('run:OPS-2');
  assert.equal(run.phase, 'done', run.error);
  assert.equal(run.verdict.answer, 'email');
  assert.deepEqual(run.graph, { source: 'found', metric: 'traces_service_graph_request_total', edges: 13, services: 11 });
  // the engine's demo store at that moment: email deployed 240 s before its fault began (demoprom.instant)
  assert.deepEqual(run.deploy, { service: 'email', began: DEMO.end - 170, at: DEMO.end - 410, replicaset: 'email-xljqzn26qq', namespace: 'shop' });
  const deployed = 'email was deployed at 05:39 UTC, 4 minutes before the outage began (ReplicaSet email-xljqzn26qq, namespace shop): roll back that deploy.';
  const graph = "Call graph found by itself from the store's service-graph metrics (traces_service_graph_request_total): 13 calls between 11 services.";
  assert.ok(comments[0].includes(deployed) && comments[0].includes(graph));
  const rovo = await index.getVerdict({ issueKey: 'OPS-2' });
  assert.ok(rovo.includes(deployed) && rovo.includes(graph));
  const requested = await call('rollback', {}, 'OPS-2');
  assert.equal(requested.key, 'OPS-3');
  assert.ok(filed[0].includes(deployed));
  // what fixed will look like, written from the demo store's own 10 minutes: in the request, back to the panel, on the run
  assert.deepEqual(requested.expected.map((r) => `${r.service} ${r.metric}`), ['email error_rate', 'checkout error_rate']);
  assert.deepEqual(store.get('run:OPS-2').expected, requested.expected);
  assert.ok(filed[0].includes('What fixed will look like: ') && filed[0].includes('written now, before the rollback. These 2 readings are abnormal now'), filed[0]);
  const { fixCheck } = await call('verifyFix', {}, 'OPS-2');
  assert.equal(fixCheck.cleared, true);
  assert.deepEqual(fixCheck.expected.map((r) => [r.service, r.back]), [['email', true], ['checkout', true]]);
  // signed: the record's rollback entry holds the list, and the words name it
  assert.equal(store.get('run:OPS-2').expectedEntry, requested.expectedEntry);
  assert.equal(fixCheck.expectedEntry, requested.expectedEntry);
  assert.match(comments.at(-1), /and it stopped\. Signed before the rollback \(entry \d of the incident's record\): 2 readings had to come back under their limits, and 2 of 2 did \(email error rate is [\d.]+%, limit [\d.]+%; checkout error rate is [\d.]+%, limit [\d.]+%\)\. On your own store,/);
  assert.deepEqual(asked, []);
});

// --- the loop closes itself: the rollback request Sherlog filed, moved to a done status ----------------------------

const DONE_STATUS = { id: '10002', name: 'Done', statusCategory: { id: 3, key: 'done' } };
const DOING_STATUS = { id: '10001', name: 'In Progress', statusCategory: { id: 4, key: 'indeterminate' } };
const ROLLBACK_SUMMARY = 'Roll back checkout: root cause of INC-4 (Sherlog)';
/** Jira's avi:jira:updated:issue for a work item moved to a status, as Atlassian's events reference gives it. */
const movedTo = (key, to, { summary = ROLLBACK_SUMMARY, id = '10154' } = {}) => ({
  eventType: 'avi:jira:updated:issue',
  issue: { id: '10073', key, fields: { summary, status: to } },
  changelog: { id, items: [{ field: 'status', fieldId: 'status', from: DOING_STATUS.id, fromString: DOING_STATUS.name, to: to.id, toString: to.name }] },
  associatedStatuses: [DOING_STATUS, to],
});
const SITE = { installContext: 'ari:cloud:jira::site/c1' };
const { DEMO: RECORDED, QUERIES } = await import('./store-fakes.js'); // a recorded outage: email failing
const AWAITING = { phase: 'done', kind: 'monitoring', end: RECORDED.end, updatedAt: 1, requestId: 'R', rollbackKey: 'INC-5',
  verdict: { answer: 'checkout', causes: [{ service: 'checkout', confidence: 0.9, verified: true }] } };

/** A team's store holding the recorded outage, every reading now back at its healthy level when `cleared` (else still
    where the outage left it), and a Jira that records every comment and every verdict property written. `checks`
    counts the fix checks: each reads the last 10 minutes of latency once. */
function loopFakes(cleared = true) {
  const seen = { checks: 0, comments: [], properties: [], asked: [] };
  store.set('source', { url: 'https://prom.example.com', config: { queries: QUERIES }, auto: true, demo: false });
  sherlogFetch = async (url) => {
    const params = new URL(url).searchParams;
    const answer = RECORDED.answers[params.get('query')];
    const start = Number(params.get('start'));
    if (start < RECORDED.end) return ok(answer); // the incident's own 10 minutes
    if (params.get('query') === QUERIES.latency_ms) seen.checks += 1;
    const level = (values) => (cleared ? values.slice(0, 60).reduce((sum, [, v]) => sum + Number(v), 0) / 60 : values.at(-1)[1]);
    return ok({ ...answer, data: { ...answer.data, result: answer.data.result.map((r) => ({ ...r,
      values: Array.from({ length: 123 }, (_, i) => [start + 5 * i, String(level(r.values))]) })) } });
  };
  jira = async (path, opts = {}, as) => {
    const p = String(path);
    seen.asked.push(p);
    if (p.endsWith('/comment') && opts.method === 'POST') {
      const body = JSON.parse(opts.body);
      seen.comments.push({ on: p.split('/')[5], as, text: body.body.content[0].content[0].text, internal: body.properties[0].value.internal });
    }
    if (p.includes('/properties/sherlog.verdict')) seen.properties.push(JSON.parse(opts.body));
    return ok({}, 201);
  };
  return seen;
}

test('when the rollback request is moved to a done status the fix is checked by itself: kept, said on both, indexed; once', async () => {
  store.set('run:INC-4', AWAITING);
  store.set('rollback:INC-5', { issueKey: 'INC-4' });
  const seen = loopFakes();
  assert.equal(await index.onIssueUpdated(movedTo('INC-5', DONE_STATUS), SITE), undefined);
  const { fixCheck } = store.get('run:INC-4');
  assert.equal(fixCheck.cleared, true);
  assert.equal(fixCheck.auto, 'INC-5');
  assert.deepEqual(seen.comments.map((c) => [c.on, c.as, c.internal]), [['INC-4', 'app', true], ['INC-5', 'app', true]]);
  assert.equal(seen.comments[0].text, 'Checked by itself when INC-5 was resolved. After the team rolled back checkout, '
    + 'every reading is back to normal: the fix worked.');
  assert.equal(seen.properties.at(-1).proof, 'fix_verified');
  assert.deepEqual(store.get('rollback:INC-5'), { issueKey: 'INC-4', checked: '10154' });
  assert.deepEqual(await index.fixGate(transition('INC-4')), { result: true }); // the incident can now be resolved
  // the event is delivered again, and the request is touched again: nothing more is checked or said
  await index.onIssueUpdated(movedTo('INC-5', DONE_STATUS), SITE);
  await index.onIssueUpdated(movedTo('INC-5', DONE_STATUS, { id: '10199' }), SITE); // the fix is already verified
  assert.equal(seen.checks, 1);
  assert.equal(seen.comments.length, 2);
});

test('two deliveries of the same move in the same instant check the fix once: the move is claimed in one storage step', async (t) => {
  store.set('run:INC-4', AWAITING);
  store.set('rollback:INC-5', { issueKey: 'INC-4' });
  const seen = loopFakes();
  const { kvs } = await import('@forge/kvs');
  const sets = t.mock.method(kvs, 'set');
  await Promise.all([index.onIssueUpdated(movedTo('INC-5', DONE_STATUS), SITE), index.onIssueUpdated(movedTo('INC-5', DONE_STATUS), SITE)]);
  assert.equal(seen.checks, 1);
  assert.equal(seen.comments.length, 2); // once on the incident, once on the request
  const claims = sets.mock.calls.filter((c) => c.arguments[0] === 'rollback:INC-5').map((c) => c.arguments[2]);
  assert.deepEqual(claims, Array(2).fill({ keyPolicy: 'OVERRIDE', returnValue: 'PREVIOUS' })); // each hands back what it replaced
  assert.deepEqual(store.get('rollback:INC-5'), { issueKey: 'INC-4', checked: '10154' });
});

test('any other update, and any work item Sherlog did not file, is left alone', async (t) => {
  store.set('run:INC-4', AWAITING);
  store.set('rollback:INC-5', { issueKey: 'INC-4' });
  const seen = loopFakes();
  const reads = t.mock.method(store, 'get');
  // not a status change, a move that is not to done, and no issue at all: not even storage is read
  await index.onIssueUpdated({ ...movedTo('INC-5', DONE_STATUS), changelog: { id: '1', items: [{ field: 'summary', fieldId: 'summary' }] } }, SITE);
  await index.onIssueUpdated(movedTo('INC-5', DOING_STATUS), SITE);
  await index.onIssueUpdated({ changelog: movedTo('INC-5', DONE_STATUS).changelog }, SITE);
  await index.onIssueUpdated(undefined, SITE);
  assert.equal(reads.mock.callCount(), 0);
  // some other work item is finished: one storage read, and nothing else
  await index.onIssueUpdated(movedTo('WEB-12', DONE_STATUS, { summary: 'Upgrade the database' }), SITE);
  assert.equal(reads.mock.callCount(), 1);
  // a work item whose summary only looks like Sherlog's: the incident's run names INC-5, not this one
  await index.onIssueUpdated(movedTo('WEB-13', DONE_STATUS), SITE);
  // a new run has replaced the one the request was filed from
  store.set('run:INC-4', { phase: 'done', kind: 'monitoring', demo: true, end: 1800, requestId: 'R2', verdict: { answer: 'cart', causes: [] } });
  await index.onIssueUpdated(movedTo('INC-5', DONE_STATUS), SITE);
  assert.equal(seen.checks, 0);
  assert.deepEqual(seen.asked, []);
  assert.equal(store.get('run:INC-4').fixCheck, undefined);
  assert.deepEqual(store.get('rollback:INC-5'), { issueKey: 'INC-4' });
});

test('a request filed before its record was kept is found through its summary; a check that does not clear says what to do', async () => {
  store.set('run:INC-4', AWAITING); // an older run: no rollback:INC-5 record
  const seen = loopFakes(false);
  await index.onIssueUpdated(movedTo('INC-5', DONE_STATUS), SITE);
  assert.equal(store.get('run:INC-4').fixCheck.cleared, false);
  assert.equal(store.get('run:INC-4').fixCheck.auto, 'INC-5');
  // the rollback is an experiment with a result: the demo broke email, and checkout, which calls it, was rolled back
  const showed = "What the rollback showed: checkout is still abnormal, and so is email, which it calls: checkout's trouble may come from email. Look next at email: it accounts for 2 of the 2 services still abnormal.";
  assert.equal(seen.comments[1].text, 'Checked by itself when INC-5 was resolved. After the team rolled back checkout, still abnormal: checkout error rate, '
    + `email error rate. The fix did not clear it. ${showed} Readings can take a few minutes to settle after a rollback: check again in the Sherlog panel on the incident.`);
  assert.deepEqual(store.get('run:INC-4').fixCheck.next, { back: false, next: 'email', explains: 2, of: 2 });
  assert.equal(seen.properties.at(-1).proof, 'fix_failed');
  assert.deepEqual(store.get('rollback:INC-5'), { issueKey: 'INC-4', checked: '10154' });
  // reopened, rolled back properly and done again: a new move, so it is checked again
  loopFakes(true);
  await index.onIssueUpdated(movedTo('INC-5', DONE_STATUS, { id: '10160' }), SITE);
  assert.equal(store.get('run:INC-4').fixCheck.cleared, true);
  // the button's own check carries no such hint, and does not say it ran by itself
  store.set('run:INC-4', AWAITING);
  const again = loopFakes(false);
  await call('verifyFix', {}, 'INC-4');
  assert.ok(again.comments[0].text.endsWith(`The fix did not clear it. ${showed}`));
  assert.ok(!again.comments[0].text.includes('by itself'));
});

test("on a team's store, a rollback that did not stop the outage is followed by the next request; the rollback that works judges the first answer wrong", async () => {
  store.set('run:INC-4', AWAITING);
  store.set('rollback:INC-5', { issueKey: 'INC-4' });
  loopFakes(false);
  await call('verifyFix', {}, 'INC-4');
  const first = store.get('run:INC-4').fixCheck; // Sherlog named checkout; email, which it calls, is what broke
  assert.deepEqual([first.cleared, first.service, first.named, first.next.next], [false, 'checkout', undefined, 'email']);
  const filed = [];
  const filing = (fake) => async (path, opts = {}, as = 'app') => {
    const p = String(path);
    if (p.includes('fields=summary,project')) return ok({ fields: { summary: 'Orders fail', project: { key: 'INC' } } });
    if (p.includes('createmeta')) return ok({ issueTypes: [{ id: '2', name: 'Task' }] });
    if (p.endsWith('/rest/api/3/issue') && opts.method === 'POST') {
      filed.push(JSON.parse(opts.body).fields);
      return ok({ key: 'INC-6' }, 201);
    }
    return fake(path, opts, as);
  };
  jira = filing(jira);
  const next = await call('rollback', { next: true }, 'INC-4');
  assert.deepEqual(next, { key: 'INC-6', type: 'Task', service: 'email', tried: [{ service: 'checkout', rollbackKey: 'INC-5', next: first.next }] });
  assert.equal(filed[0].summary, 'Roll back email: next suspect for INC-4 (Sherlog)');
  const words = JSON.stringify(filed[0].description);
  assert.ok(words.includes('A rollback for INC-4 (Orders fail) did not stop the outage, and its fix check said to look next at '), words);
  assert.ok(!words.includes('Which deploy') && !words.includes('What fixed will look like')); // no deploy of email was named, and no list was written
  const run = store.get('run:INC-4');
  assert.deepEqual([run.rollbackKey, run.rollbackOf, 'fixCheck' in run, run.tried], ['INC-6', 'email', false, next.tried]);
  assert.deepEqual(store.get('rollback:INC-6'), { issueKey: 'INC-4' });
  assert.match((await call('rollback', { next: true }, 'INC-4')).error, /^A next rollback can be requested once a fix check found the outage still going/);
  assert.equal(filed.length, 1);
  // the first request, moved to done again, is no longer this incident's: nothing is checked
  const fixed = loopFakes(true);
  await index.onIssueUpdated(movedTo('INC-5', DONE_STATUS, { id: '10170' }), SITE);
  assert.deepEqual([fixed.checks, 'fixCheck' in store.get('run:INC-4')], [0, false]);
  // the next one done: checked by itself, and the outage stopped. Sherlog had named another service, and says so of itself
  await index.onIssueUpdated(movedTo('INC-6', DONE_STATUS, { summary: 'Roll back email: next suspect for INC-4 (Sherlog)', id: '10171' }), SITE);
  const second = store.get('run:INC-4').fixCheck;
  assert.deepEqual([second.cleared, second.service, second.named, second.tried, second.auto], [true, 'email', 'checkout', ['checkout'], 'INC-6']);
  assert.equal(fixed.comments.at(-1).text, 'Checked by itself when INC-6 was resolved. After the team rolled back email, every reading is back to normal: the fix worked. '
    + 'Rolled back before it, and the outage went on: checkout. Sherlog had named checkout as the root cause: this fix check counts that answer as wrong.');
  assert.deepEqual(fixed.comments.slice(-2).map((c) => c.on), ['INC-4', 'INC-6']);
  // nowhere to go after a fix that worked
  assert.match((await call('rollback', { next: true }, 'INC-4')).error, /^A next rollback can be requested once/);
});

test('a fix check still reading when the next rollback is requested keeps nothing: it read the rollback before', async () => {
  store.set('run:INC-4', AWAITING);
  const seen = loopFakes(false);
  const reading = sherlogFetch;
  const chained = { ...AWAITING, rollbackKey: 'INC-6', rollbackOf: 'email', tried: [{ service: 'checkout', rollbackKey: 'INC-5' }] };
  sherlogFetch = async (url) => {
    store.set('run:INC-4', chained); // the next request, filed while the store is read
    return reading(url);
  };
  assert.equal((await call('verifyFix', {}, 'INC-4')).error, 'The next rollback was requested while the fix was checked. Check the fix when that rollback is done.');
  assert.deepEqual(store.get('run:INC-4'), chained);
  assert.deepEqual(seen.comments, []);
});

test("a wrong service is rolled back first on purpose only on a demo incident; anywhere else the request is refused, and a filed request is answered as before", async () => {
  store.set('run:INC-4', { ...AWAITING, rollbackKey: undefined, verdict: { ...AWAITING.verdict, blast: { abnormal: ['checkout', 'email'], explained: ['checkout', 'email'] } } });
  assert.equal((await call('rollback', { wrongFirst: true }, 'INC-4')).error, 'A wrong service can be rolled back first on a demo incident whose outage reached more than its root cause.');
  store.set('run:INC-4', AWAITING);
  assert.deepEqual(await call('rollback', { wrongFirst: true }, 'INC-4'), { key: 'INC-5' });
  assert.deepEqual(await call('rollback', {}, 'INC-4'), { key: 'INC-5' });
});

test("a rollback request on a team's store writes down what fixed will look like from one more read of the incident's 10 minutes; a store that does not answer costs the request only the list", async (t) => {
  let description;
  const filing = async (path, opts = {}) => {
    const p = String(path);
    if (p.includes('fields=summary,project')) return ok({ fields: { summary: 'Errors', project: { key: 'INC' } } });
    if (p.includes('createmeta')) return ok({ issueTypes: [{ id: '2', name: 'Task' }] });
    if (p.endsWith('/rest/api/3/issue') && opts.method === 'POST') {
      description = JSON.stringify(JSON.parse(opts.body).fields.description);
      return ok({ key: 'INC-5' }, 201);
    }
    return ok({}, 201);
  };
  store.set('run:INC-4', { ...AWAITING, rollbackKey: undefined });
  loopFakes();
  const read = sherlogFetch;
  let queries = 0;
  sherlogFetch = (url) => { queries += 1; return read(url); };
  jira = filing;
  const requested = await call('rollback', {}, 'INC-4');
  assert.equal(queries, 4, 'the four readings, once');
  // the recorded outage: email failing, and checkout, which calls it
  assert.deepEqual(requested.expected.map((r) => [r.service, r.metric, r.healthy < r.limit && r.limit < r.now]), [['email', 'error_rate', true], ['checkout', 'error_rate', true]]);
  assert.deepEqual(store.get('run:INC-4').expected, requested.expected);
  assert.ok(description.includes('What fixed will look like: ') && description.includes('email') && description.includes('error rate: under '), description);
  // the store hangs: after the budget the request is filed as it always was, with no list, and nothing is scored later
  store.set('run:INC-4', { ...AWAITING, rollbackKey: undefined });
  sherlogFetch = () => new Promise(() => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const waiting = call('rollback', {}, 'INC-4');
  for (let hop = 0; hop < 50; hop += 1) await new Promise(setImmediate);
  assert.equal(store.get('run:INC-4').rollbackKey, undefined, 'still reading');
  t.mock.timers.tick(8 * 1000); // EXPECTED_BUDGET_MS (src/fix-check.js)
  assert.deepEqual(await waiting, { key: 'INC-5', type: 'Task' });
  assert.equal(store.get('run:INC-4').rollbackKey, 'INC-5');
  assert.equal('expected' in store.get('run:INC-4'), false);
  assert.ok(!description.includes('What fixed will look like'));
});

test('filing a rollback request keeps the way back to its incident, and files it with a summary the fallback reads', async (t) => {
  store.set('run:INC-4', { ...AWAITING, rollbackKey: undefined });
  let summary;
  const filing = async (path, opts = {}) => {
    const p = String(path);
    if (p.includes('fields=summary,project')) return ok({ fields: { summary: 'Errors', project: { key: 'INC' } } });
    if (p.includes('createmeta')) return ok({ issueTypes: [{ id: '2', name: 'Task' }] });
    if (p.endsWith('/rest/api/3/issue') && opts.method === 'POST') {
      summary = JSON.parse(opts.body).fields.summary;
      return ok({ key: 'INC-5' }, 201);
    }
    return ok({}, 201);
  };
  jira = filing;
  assert.equal((await call('rollback', {}, 'INC-4')).key, 'INC-5');
  assert.deepEqual(store.get('rollback:INC-5'), { issueKey: 'INC-4' });
  // without the record, the summary it was filed with still leads back
  store.delete('rollback:INC-5');
  loopFakes();
  await index.onIssueUpdated(movedTo('INC-5', DONE_STATUS, { summary }), SITE);
  assert.equal(store.get('run:INC-4').fixCheck.auto, 'INC-5');
  // storage refusing the record does not fail a request that was filed
  store.set('run:INC-4', { ...AWAITING, rollbackKey: undefined });
  jira = filing;
  t.mock.method(console, 'error', () => {});
  const keep = store.set.bind(store);
  t.mock.method(store, 'set', (k, v) => { if (String(k).startsWith('rollback:')) throw new Error('storage unavailable'); return keep(k, v); });
  assert.equal((await call('rollback', {}, 'INC-4')).key, 'INC-5');
  assert.equal(store.get('run:INC-4').rollbackKey, 'INC-5');
});

test("an event that leaves the new status's category out has Jira asked once, as the app", async () => {
  store.set('run:INC-4', AWAITING);
  store.set('rollback:INC-5', { issueKey: 'INC-4' });
  const bare = { ...movedTo('INC-5', DONE_STATUS), associatedStatuses: undefined, issue: { id: '1', key: 'INC-5', fields: { summary: ROLLBACK_SUMMARY } } };
  const seen = loopFakes();
  const record = jira;
  let status = DOING_STATUS;
  const asked = [];
  jira = async (path, opts, as) => {
    if (String(path).endsWith('/issue/INC-5?fields=status')) {
      asked.push(as);
      return ok({ fields: { status } });
    }
    return record(path, opts, as);
  };
  await index.onIssueUpdated(bare, SITE); // Jira says it is not done
  assert.equal(seen.checks, 0);
  status = DONE_STATUS;
  await index.onIssueUpdated(bare, SITE);
  assert.deepEqual(asked, ['app', 'app']);
  assert.equal(seen.checks, 1);
  assert.equal(store.get('run:INC-4').fixCheck.auto, 'INC-5');
});

test('a check that could not run by itself is said on the incident, once, with the way to check it; nothing is thrown', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  store.set('run:INC-4', AWAITING);
  store.set('rollback:INC-5', { issueKey: 'INC-4' });
  const seen = loopFakes();
  const keep = store.set.bind(store);
  const refusing = t.mock.method(store, 'set', (k, v) => { // the app's storage refuses the check's result
    if (k === 'run:INC-4') throw new Error('storage unavailable');
    return keep(k, v);
  });
  assert.equal(await index.onIssueUpdated(movedTo('INC-5', DONE_STATUS), SITE), undefined);
  assert.equal(store.get('run:INC-4').fixCheck, undefined);
  assert.deepEqual(seen.comments.map((c) => [c.on, c.as, c.internal]), [['INC-4', 'app', true]]);
  assert.equal(seen.comments[0].text, 'Sherlog tried to check the fix by itself when INC-5 was resolved, and could not: '
    + 'The fix could not be checked. Click Verify the fix in the Sherlog panel on this incident to check it.');
  await index.onIssueUpdated(movedTo('INC-5', DONE_STATUS), SITE); // the same event again: not said twice
  assert.equal(seen.comments.length, 1);
  refusing.mock.restore();
  // a run that cannot be checked says why, in the words the button would use
  store.set('run:INC-4', { ...AWAITING, end: undefined });
  await index.onIssueUpdated(movedTo('INC-5', DONE_STATUS, { id: '10155' }), SITE);
  assert.match(seen.comments[1].text, /could not: This run is older than the fix check\. Investigate from monitoring again, then check the fix\. Click Verify the fix/);
  assert.equal(logged.mock.callCount(), 1); // the refused result; a check refused with a reason is no error
});

test('the automatic fix check never throws, whatever fails: Jira, its own comment, or storage', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  store.set('run:INC-4', { ...AWAITING, end: undefined });
  store.set('rollback:INC-5', { issueKey: 'INC-4' });
  jira = async () => ok({}, 403);
  // the event's status category missing, and Jira refusing to say
  const bare = { ...movedTo('INC-5', DONE_STATUS), associatedStatuses: undefined, issue: { key: 'INC-5', fields: { summary: ROLLBACK_SUMMARY } } };
  assert.equal(await index.onIssueUpdated(bare, SITE), undefined);
  assert.deepEqual(store.get('rollback:INC-5'), { issueKey: 'INC-4' }); // not marked as checked: it never got that far
  // the check cannot run, and Jira refuses the comment that would say so
  assert.equal(await index.onIssueUpdated(movedTo('INC-5', DONE_STATUS, { id: '10156' }), SITE), undefined);
  t.mock.method(store, 'get', () => { throw new Error('storage unavailable'); });
  assert.equal(await index.onIssueUpdated(movedTo('INC-5', DONE_STATUS, { id: '10157' }), SITE), undefined);
  assert.equal(logged.mock.callCount(), 3);
});

// --- what a run keeps of the telemetry itself: the first look while Claude works, and the charted reading -----------

test('while Claude works the stored run already holds the no-AI first look; the finished run keeps it and the charted reading', async () => {
  store.set('run:INC-2', { phase: 'queued', kind: 'sample', requestId: 'R', updatedAt: Date.now() });
  const script = [
    [{ id: 'a', type: 'function', function: { name: 'get_metric', arguments: '{"service":"cache","metric":"latency_ms"}' } }],
    [{ id: 'b', type: 'function', function: { name: 'submit_ranking', arguments: JSON.stringify({ causes: [{ service: 'cache', fault_type: 'latency', reason: 'r', confidence: 0.9, evidence: ['c1'] }], ticket_note: 'n', customer_update: 'u' }) } }],
  ];
  let whileWorking;
  llm = async () => {
    whileWorking ??= await call('get', {}, 'INC-2'); // what the panel reads before Claude has answered anything
    return { choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: script.shift() } }] };
  };
  jira = async () => ok({}, 201);
  await index.runJob({ body: { issueKey: 'INC-2', cloudId: 'c1', requestId: 'R', request: { kind: 'sample' } } });
  assert.equal(whileWorking.phase, 'investigating');
  assert.equal(whileWorking.verdict, undefined);
  assert.deepEqual(whileWorking.firstLook.suspects.map((s) => s.service), ['cache', 'cart', 'checkout']);
  const run = store.get('run:INC-2');
  assert.deepEqual(run.firstLook, whileWorking.firstLook);
  assert.deepEqual([run.reading.service, run.reading.metric, run.reading.before.length], ['cache', 'latency_ms', 24]);
  // neither goes to the dashboard or the history, which keep the verdict only
  await call('start', { kind: 'sample' }, 'INC-2');
  const [earlier] = await call('history', {}, 'INC-2');
  assert.equal(earlier.firstLook, undefined);
  assert.equal(earlier.reading, undefined);
});

test("a fix check on the team's own store keeps the charted reading's outline after the rollback, and hands it to the panel", async (t) => {
  const fixtures = JSON.parse((await import('node:fs')).readFileSync(new URL('./fixtures/engine-parity.json', import.meta.url), 'utf8'));
  const team = fixtures.stores['demo-store'];
  store.set('source', { url: 'https://prom.example.com', config: { queries: team.queries }, auto: true, demo: false });
  const reading = { service: 'email', metric: 'error_rate', normal: 0.00125, before: Array(24).fill(0.3) };
  store.set('run:INC-4', { ...AWAITING, demo: false, end: team.end, verdict: { answer: 'email', causes: [] }, reading });
  sherlogFetch = async (url) => ({ ok: true, status: 200, text: async () => JSON.stringify(team.answers[new URL(url).searchParams.get('query')]) });
  jira = async () => ok({}, 201);
  t.mock.method(Date, 'now', () => team.end * 1000); // checked at once: the last 10 minutes are still the incident's own
  const reply = await call('verifyFix', {}, 'INC-4');
  assert.equal(reply.fixCheck.cleared, false);
  assert.equal(reply.fixCheck.method, 'monitoring');
  assert.equal(reply.reading.after.length, 24);
  assert.ok(reply.reading.after.at(-1) > 0.2, 'the error rate has not come down');
  assert.deepEqual(reply.reading.before, reading.before);
  assert.deepEqual(store.get('run:INC-4').reading, reply.reading);
  // checked again when the store no longer reports that reading: the earlier outline does not stay beside the new check
  store.set('run:INC-4', { ...store.get('run:INC-4'), reading: { ...reply.reading, metric: 'no_such_metric' } });
  const later = await call('verifyFix', {}, 'INC-4');
  assert.equal('after' in later.reading, false);
  assert.equal('after' in store.get('run:INC-4').reading, false);
  assert.deepEqual(later.reading.before, reading.before);
  // the demo store's replay returns no readings, so a demo run's reading stays as it was
  store.set('run:INC-4', { ...AWAITING, demo: true, reading });
  const demo = await call('verifyFix', {}, 'INC-4');
  assert.deepEqual(demo.reading, reading);
  assert.deepEqual(store.get('run:INC-4').reading, reading);
});
