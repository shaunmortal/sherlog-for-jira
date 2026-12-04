// The Forge glue in src/index.js, with Forge's storage, queue, resolver and Jira API replaced by small fakes:
// queueing and de-duplication, a superseded run never writing over a newer one, run history, the admin check,
// the dashboard showing only issues the viewer can see, the rollback request's fallback, the incident trigger.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
const secrets = new Map();
const pushed = [];
const defs = {};
let jira = async () => ({ ok: true, status: 200, json: async () => ({}) });
let sherlogFetch = async () => { throw new Error('no network in tests'); };
let llm = async () => { throw new Error('no model in tests'); };

mock.module('@forge/kvs', {
  namedExports: {
    kvs: {
      get: async (k) => store.get(k),
      set: async (k, v) => { store.set(k, structuredClone(v)); },
      getSecret: async (k) => secrets.get(k),
      setSecret: async (k, v) => { secrets.set(k, v); },
      deleteSecret: async (k) => { secrets.delete(k); },
      query: () => {
        const q = {
          prefix: '',
          where(_, cond) { this.prefix = cond.prefix; return this; },
          limit() { return this; },
          cursor() { return this; },
          async getMany() {
            return { results: [...store].filter(([k]) => k.startsWith(this.prefix)).map(([key, value]) => ({ key, value })) };
          },
        };
        return q;
      },
    },
    WhereConditions: { beginsWith: (prefix) => ({ prefix }) },
  },
});
mock.module('@forge/llm', { namedExports: { chat: (...a) => llm(...a) } });
mock.module('@forge/events', { namedExports: {
  Queue: class { async push(e) { pushed.push(e); } },
  InvocationError: class { constructor(retryOptions) { this.retryOptions = retryOptions; } },
  InvocationErrorCode: { FUNCTION_UPSTREAM_RATE_LIMITED: 'FUNCTION_UPSTREAM_RATE_LIMITED' },
} });
mock.module('@forge/resolver', {
  defaultExport: class { define(name, fn) { defs[name] = fn; } getDefinitions() { return defs; } },
});
mock.module('@forge/api', {
  defaultExport: {
    // the third argument says who asked, for the tests that care
    asUser: () => ({ requestJira: (p, o) => jira(p, o, 'user'), requestConfluence: (p, o) => jira(p, o, 'user') }),
    asApp: () => ({ requestJira: (p, o) => jira(p, o, 'app') }),
  },
  namedExports: {
    fetch: (...a) => sherlogFetch(...a),
    route: (strings, ...values) => strings.reduce((out, s, i) => out + s + (i < values.length ? encodeURIComponent(values[i]) : ''), ''),
  },
});

const index = await import('../src/index.js');
const call = (name, payload = {}, issue = 'INC-1') => defs[name]({ payload, context: { cloudId: 'c1', extension: { issue: { key: issue } } } });
const ok = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });

beforeEach(() => {
  store.clear(); secrets.clear(); pushed.length = 0;
  jira = async () => ok({});
  sherlogFetch = async () => { throw new Error('no network in tests'); };
  llm = async () => { throw new Error('no model in tests'); };
});

test('a start is queued once; a second start while it runs is refused', async () => {
  const first = await call('start', { kind: 'sample' });
  assert.equal(first.phase, 'queued');
  assert.equal(pushed.length, 1);
  const again = await call('start', { kind: 'sample' });
  assert.match(again.refused, /already working/);
  assert.equal(pushed.length, 1);
});

test('a finished run moves to the history when a new one starts, so nothing found before is lost', async () => {
  store.set('run:INC-1', { phase: 'done', kind: 'monitoring', updatedAt: 1, verdict: { answer: 'cache', causes: [] },
    feedback: { right: true }, pirUrl: 'https://x/p' });
  await call('start', { kind: 'sample' });
  const history = await call('history');
  assert.equal(history.length, 1);
  assert.equal(history[0].verdict.answer, 'cache');
  assert.equal(history[0].pirUrl, 'https://x/p');
  assert.deepEqual(history[0].feedback, { right: true });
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
  assert.equal(run.end, demo.end); // 5 minutes after the alert's start, not the moment the incident was filed
  assert.deepEqual(run.onset, { source: 'alert', alert: 'HighErrorRate', at: activeAt, guard: 0 });
  assert.equal(run.verdict.answer, 'email');
  assert.equal(asked[0].url, 'https://prom.example.com/api/v1/alerts');
  assert.ok(asked.every((a) => a.auth === 'Bearer t0k'));
  const said = `Start taken from your alert HighErrorRate, active since ${new Date(activeAt * 1000).toISOString().slice(11, 16)} UTC.`;
  assert.ok(JSON.stringify(posted[0].body).includes(said));
});

test('verifying the fix asks Sherlog, keeps the answer, and says so on the incident and the rollback request', async () => {
  store.set('run:INC-4', { phase: 'done', kind: 'monitoring', demo: true, end: 1700, updatedAt: 1, rollbackKey: 'INC-5',
    verdict: { answer: 'checkout', causes: [] } });
  store.set('source', { url: 'https://sherlog-jade.vercel.app/demo/prometheus', demo: true, auto: true });
  let asked;
  sherlogFetch = async (url, init) => {
    asked = { url, body: JSON.parse(init.body) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ cleared: true, still_abnormal: [], demo: true, method: 'replay' }) };
  };
  const commentedOn = [];
  jira = async (path, opts = {}) => {
    if (String(path).endsWith('/comment') && opts.method === 'POST') commentedOn.push(String(path).split('/')[5]);
    return ok({}, 201);
  };
  const { fixCheck } = await call('verifyFix', {}, 'INC-4');
  assert.match(asked.url, /\/api\/sources\/verify-fix$/);
  assert.deepEqual(asked.body, { source: { url: 'https://sherlog-jade.vercel.app/demo/prometheus' }, end: 1700, rolled_back: 'checkout' });
  assert.equal(fixCheck.cleared, true);
  assert.equal(store.get('run:INC-4').fixCheck.cleared, true);
  assert.deepEqual(commentedOn, ['INC-4', 'INC-5']);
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
  store.set('run:INC-4', { phase: 'done', kind: 'monitoring', end: 1700, updatedAt: 1, rollbackKey: 'INC-5', requestId: 'old',
    verdict: { answer: 'checkout', causes: [] } });
  store.set('source', { url: 'https://sherlog-jade.vercel.app/demo/prometheus', demo: true, auto: true });
  sherlogFetch = async () => {
    store.set('run:INC-4', { phase: 'queued', kind: 'monitoring', requestId: 'new', updatedAt: Date.now() }); // clicked meanwhile
    return { ok: true, status: 200, text: async () => JSON.stringify({ cleared: true, still_abnormal: [], method: 'replay' }) };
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

test("testing a team's store reads it straight from Atlassian, with its token, and says what it found", async () => {
  jira = async (path) => (String(path).includes('mypermissions') ? ok({ permissions: { ADMINISTER: { havePermission: true } } }) : ok({}));
  const fixtures = JSON.parse((await import('node:fs')).readFileSync(new URL('./fixtures/engine-parity.json', import.meta.url), 'utf8'));
  const demo = fixtures.stores['demo-store'];
  const asked = [];
  sherlogFetch = async (url, init) => {
    asked.push({ url, auth: init?.headers?.Authorization });
    const answer = demo.answers[new URL(url).searchParams.get('query')];
    return { ok: true, status: 200, text: async () => JSON.stringify(answer) };
  };
  const realNow = Date.now;
  Date.now = () => demo.end * 1000;
  try {
    const found = await call('settings:test', { url: 'https://prom.example.com', token: 't0k', config: { queries: demo.queries } });
    assert.equal(found.services.length, 11);
    assert.equal(found.alarm, true);
  } finally {
    Date.now = realNow;
  }
  assert.equal(asked.length, 4);
  assert.ok(asked.every((a) => a.url.startsWith('https://prom.example.com/api/v1/query_range?') && a.auth === 'Bearer t0k'));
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
  store.set('run:INC-1', { phase: 'done', kind: 'monitoring', updatedAt: 1, verdict: { answer: 'cache', causes: [] } });
  for (const request of [{ kind: 'sample' }, { kind: 'moriarty' }, { kind: 'drill', service: 'payments', fault: 'latency' },
    { kind: 'monitoring', demoStore: true }]) {
    assert.match((await call('start', request, 'INC-1')).refused, /never run on a real incident.*Create a demo incident/, request.kind);
  }
  assert.match((await call('start', { kind: 'sample' }, 'INC-2')).refused, /real incident/); // labelled incident
  assert.match(await index.sampleAction({ issueKey: 'INC-1' }, { cloudId: 'c1' }), /Create a demo incident/);
  assert.equal(pushed.length, 0);
  assert.equal(store.get('run:INC-1').verdict.answer, 'cache');
  assert.equal(store.get('usage'), undefined); // a refusal costs none of the site's share
  assert.equal((await call('realIncident', {}, 'INC-1')).real, true);
  assert.equal((await call('start', { kind: 'monitoring', end: Date.now() / 1000 }, 'INC-1')).phase, 'queued'); // its own investigation still runs
});

test('a demo still runs on a Task, and on a demo incident', async () => {
  jira = workItems({
    'DEV-1': { issuetype: { name: 'Task' }, labels: [] },
    'OPS-3': { issuetype: { name: '[System] Incident' }, labels: ['sherlog-demo'] },
  });
  assert.equal((await call('start', { kind: 'sample' }, 'DEV-1')).phase, 'queued');
  assert.equal((await call('start', { kind: 'moriarty' }, 'OPS-3')).phase, 'queued');
  assert.equal(pushed.length, 2);
  assert.equal((await call('realIncident', {}, 'DEV-1')).real, false);
  assert.equal((await call('realIncident', {}, 'OPS-3')).real, false);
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
  jira = workItems({ 'OPS-2': { issuetype: { name: 'Task' }, labels: ['incident', 'sherlog-demo'] } }, async (path, opts = {}, as) => {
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

test("a demo incident's run reads Sherlog's demo store, with no token, when no store is connected", async () => {
  const fixtures = JSON.parse((await import('node:fs')).readFileSync(new URL('./fixtures/engine-parity.json', import.meta.url), 'utf8'));
  const demo = fixtures.stores['demo-store'];
  store.set('run:OPS-1', { phase: 'queued', kind: 'monitoring', requestId: 'D', by: 'automation', demo: true, updatedAt: Date.now() });
  const asked = [];
  sherlogFetch = async (url, init) => {
    asked.push({ url, auth: init?.headers?.Authorization });
    const answer = url.includes('/truth?') ? { root: 'email', fault: 'errors' } : demo.answers[new URL(url).searchParams.get('query')];
    return { ok: true, status: 200, text: async () => JSON.stringify(answer) };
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
  assert.equal(run.truth.root, 'email');
  assert.equal(run.commented, true);
  const reads = asked.filter((a) => a.url.includes('/api/v1/query_range?'));
  assert.equal(reads.length, 4);
  assert.ok(reads.every((a) => a.url.startsWith(`${DEMO_URL}/api/v1/query_range?`) && a.auth === undefined));
});

test("a demo incident's fix is checked on the demo store, with no store connected", async () => {
  store.set('run:OPS-1', { phase: 'done', kind: 'monitoring', demo: true, end: 1700, updatedAt: 1, rollbackKey: 'OPS-2',
    verdict: { answer: 'email', causes: [] } });
  let asked;
  sherlogFetch = async (url, init) => {
    asked = { url, body: JSON.parse(init.body) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ cleared: true, still_abnormal: [], method: 'replay' }) };
  };
  const { fixCheck } = await call('verifyFix', {}, 'OPS-1');
  assert.equal(fixCheck.cleared, true);
  assert.deepEqual(asked.body, { source: { url: DEMO_URL }, end: 1700, rolled_back: 'email' });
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
  const { DEMO, SHOP_EDGES, vector } = await import('./store-fakes.js');
  store.set('run:OPS-2', { phase: 'queued', kind: 'monitoring', requestId: 'D', by: 'automation', demo: true, updatedAt: Date.now() });
  const sets = [[{ namespace: 'shop', replicaset: 'email-5d4f8c7b9d' }, DEMO.end - 3 * 86400], [{ namespace: 'shop', replicaset: 'email-7c9d8f6b5d' }, DEMO.end - 420]];
  sherlogFetch = async (url) => {
    const { pathname, searchParams } = new URL(url);
    const query = searchParams.get('query') || '';
    const answer = pathname.endsWith('/truth') ? { root: 'email', fault: 'errors' }
      : pathname.endsWith('/query_range') ? DEMO.answers[query]
        : vector(query.includes('traces_service_graph') ? SHOP_EDGES : query.includes('owner_name="email"') ? sets : []);
    return { ok: true, status: 200, text: async () => JSON.stringify(answer) };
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
  assert.deepEqual(run.deploy, { service: 'email', began: DEMO.end - 170, at: DEMO.end - 420, replicaset: 'email-7c9d8f6b5d', namespace: 'shop' });
  const deployed = 'email was deployed at 05:39 UTC, 4 minutes before the outage began (ReplicaSet email-7c9d8f6b5d, namespace shop): roll back that deploy.';
  const graph = "Call graph found by itself from the store's service-graph metrics (traces_service_graph_request_total): 13 calls between 11 services.";
  assert.ok(comments[0].includes(deployed) && comments[0].includes(graph));
  const rovo = await index.getVerdict({ issueKey: 'OPS-2' });
  assert.ok(rovo.includes(deployed) && rovo.includes(graph));
  assert.equal((await call('rollback', {}, 'OPS-2')).key, 'OPS-3');
  assert.ok(filed[0].includes(deployed));
});
