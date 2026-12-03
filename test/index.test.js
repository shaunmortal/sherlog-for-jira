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
mock.module('@forge/events', { namedExports: { Queue: class { async push(e) { pushed.push(e); } } } });
mock.module('@forge/resolver', {
  defaultExport: class { define(name, fn) { defs[name] = fn; } getDefinitions() { return defs; } },
});
mock.module('@forge/api', {
  defaultExport: {
    asUser: () => ({ requestJira: (...a) => jira(...a), requestConfluence: (...a) => jira(...a) }),
    asApp: () => ({ requestJira: (...a) => jira(...a) }),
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
