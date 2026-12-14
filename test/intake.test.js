// The alert intake (src/intake.js, manifest.yml's sherlog-intake web trigger): Alertmanager, Grafana alerting or
// scripts/push-incident.mjs POST straight into Forge with the secret a Jira admin made, and no Jira API token. Forge's
// storage, queue and Jira API are the small fakes of test/forge-fakes.js (as in index.test.js); a request is shaped as
// Forge's web trigger events reference gives it: headers "nameOfTheHeader: array of strings", a string body, and
// queryParameters "{ [key: string]: string[] }". Every answer is one of the manifest's static outputs, by key.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Filter, FilterConditions, Sort, WhereConditions, entityStore, mypermissions, route, setIn } from './forge-fakes.js';
import SAMPLE from '../src/samples/checkout-outage.js';
import { afterWindow } from '../src/auto.js';
import { DEMO_URL } from '../src/settings.js';
import { demoTruth } from '../src/demo-store.js';
import { INTAKE_PER_HOUR } from '../src/limits.js';

const store = new Map();
const secrets = new Map();
const pushed = [];
const defs = {};
let admin = true;
let jira;
let urlOf = async (key) => `https://8f2c1a9e-0000-4000-8000-000000000001.hello.atlassian-dev.net/x1/${key}-a1b2c3`;
let secretRead = async (k) => secrets.get(k);

mock.module('@forge/kvs', { namedExports: {
  kvs: { get: async (k) => structuredClone(store.get(k)), set: setIn(store), delete: async (k) => { store.delete(k); }, ...entityStore(store),
    getSecret: (k) => secretRead(k), setSecret: async (k, v) => { secrets.set(k, v); }, deleteSecret: async (k) => { secrets.delete(k); } },
  WhereConditions, Filter, FilterConditions, Sort,
} });
mock.module('@forge/llm', { namedExports: { list: async () => null, chat: async () => { throw new Error('no model in tests'); } } });
mock.module('@forge/events', { namedExports: { Queue: class { async push(e) { pushed.push(e); } }, InvocationError: class {}, InvocationErrorCode: {} } });
mock.module('@forge/resolver', { defaultExport: class { define(name, fn) { defs[name] = fn; } getDefinitions() { return defs; } } });
mock.module('@forge/api', {
  defaultExport: {
    asUser: () => ({ requestJira: (p, o) => (String(p).startsWith('/rest/api/3/mypermissions?') && !String(p).includes('issueKey')
      ? ok({ permissions: { ADMINISTER: { havePermission: admin } } }) : mypermissions(p, new Set()) ?? jira.answer(p, o, 'user')) }),
    asApp: () => ({ requestJira: (p, o) => jira.answer(p, o, 'app') }),
  },
  namedExports: { route, fetch: async () => { throw new Error('no network in tests'); }, webTrigger: { getUrl: (key) => urlOf(key) } },
});

const index = await import('../src/index.js');
const { INTAKE_KEY, INTAKE_SECRET, OUT } = await import('../src/intake.js');
const ok = (body, status = 200) => ({ ok: status < 400, status, json: async () => structuredClone(body), text: async () => JSON.stringify(body) });
const quiet = (t) => ({ log: t.mock.method(console, 'log', () => {}), error: t.mock.method(console, 'error', () => {}) });
const call = (name, payload = {}) => defs[name]({ payload, context: { cloudId: 'c1' } });
const said = (mocked) => mocked.mock.calls.map((c) => c.arguments.map(String).join(' '));

const SECRET = 'q8V3t1Zr0Kc9Lm2Xp7Wn4Ys6Ab5Cd8Ef0Gh1Ij2Kl3';
const SITE = { installContext: 'ari:cloud:jira::site/c1' };
/** A web trigger request as Forge hands it to the function. */
const request = (body, { auth = `Bearer ${SECRET}`, query = {}, method = 'POST', headers } = {}) => ({
  method, path: '/x1/abc', userPath: '', queryParameters: query,
  headers: headers ?? { 'content-type': ['application/json'], ...(auth === null ? {} : { authorization: [auth] }) },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const post = (body, options) => index.intake(request(body, options), SITE);

/** Jira: work types, new work items (OPS-41 on), attachments kept with their content, issues by key, statuses,
    comments; every request noted. `refuse['METHOD path-piece']` answers a status instead, once per entry in its list. */
function fakeJira() {
  const seen = { asked: [], filed: [], attachments: [], comments: [] };
  const files = new Map();
  let next = 41;
  const statusOf = {};
  const refuse = {};
  const answer = async (path, opts = {}, as) => {
    const p = String(path);
    const method = opts.method ?? 'GET';
    seen.asked.push({ as, method, path: p, headers: opts.headers });
    const refusal = Object.entries(refuse).find(([k, v]) => k === `${method} ${p}` && v.length);
    if (refusal) return ok({ errorMessages: ['No.'] }, refusal[1].shift());
    if (p.startsWith('/rest/api/3/issue/createmeta/')) return ok({ issueTypes: [{ id: '10010', name: 'Incident', subtask: false }, { id: '10002', name: 'Task', subtask: false }] });
    if (p === '/rest/api/3/issue' && method === 'POST') {
      const { fields } = JSON.parse(opts.body);
      const key = `${fields.project.key}-${next++}`;
      seen.filed.push({ key, ...fields });
      return ok({ id: '1', key }, 201);
    }
    const attaching = /^\/rest\/api\/3\/issue\/([^/]+)\/attachments$/.exec(p);
    if (attaching && method === 'POST') {
      // the multipart form, read as Jira reads it
      const file = (await new Response(opts.body, { headers: { 'content-type': opts.headers['Content-Type'] } }).formData()).get('file');
      const id = String(20000 + files.size);
      files.set(id, await file.text());
      seen.attachments.push({ on: attaching[1], id, name: file.name, type: file.type, size: file.size });
      return ok([{ id, filename: file.name, size: file.size, mimeType: file.type }]);
    }
    const content = /^\/rest\/api\/3\/attachment\/content\/(\d+)\?redirect=false$/.exec(p);
    if (content) return files.has(content[1]) ? { ok: true, status: 200, text: async () => files.get(content[1]) } : ok({}, 404);
    const issue = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\?fields=(.*)$/.exec(p);
    if (issue?.[2] === 'summary') return ok({ key: issue[1], fields: { summary: 'Checkout is slow' } });
    if (issue?.[2] === 'issuetype,labels') return ok({ fields: { issuetype: { name: 'Incident' }, labels: [] } });
    if (issue?.[2] === 'status') return ok({ fields: { status: statusOf[issue[1]] } });
    if (p.endsWith('/comment') && method === 'POST') {
      seen.comments.push({ on: p.split('/')[5], text: JSON.parse(opts.body).body.content[0].content[0].text });
      return ok({ id: '9' }, 201);
    }
    if (/^\/rest\/api\/3\/project\/(OPS|INC)$/.test(p)) return ok({ id: '10000', key: p.split('/').pop() });
    if (p.startsWith('/rest/api/3/project/')) return ok({ errorMessages: ['No project could be found with key.'] }, 404);
    return ok({}, 200); // the verdict property, and anything else written
  };
  return { answer, seen, files, statusOf, refuse };
}

/** An Alertmanager webhook (version 4) for the group `group`, as Alertmanager sends it. */
const alertOf = (service, startsAt, status = 'firing') => ({ status, labels: { alertname: 'HighLatency', service, severity: 'page' },
  annotations: { summary: `${service} p99 latency above 200 ms`, description: `${service} has answered slowly for 2 minutes.` },
  startsAt: new Date(startsAt * 1000).toISOString(), endsAt: '0001-01-01T00:00:00Z', generatorURL: 'http://prometheus:9090/graph', fingerprint: `${service}7f3c` });
const webhook = (group, alerts) => ({ receiver: 'sherlog', status: alerts.some((a) => a?.status === 'firing') ? 'firing' : 'resolved', alerts,
  groupLabels: { alertname: group }, commonLabels: { severity: 'page' }, commonAnnotations: {}, externalURL: 'http://alertmanager:9093',
  version: '4', groupKey: `{}/{severity="page"}:{alertname="${group}"}`, truncatedAlerts: 0 });
const NOW = Math.floor(Date.now() / 1000);
const DOC = structuredClone(SAMPLE);

beforeEach(() => {
  store.clear(); secrets.clear(); pushed.length = 0;
  admin = true;
  jira = fakeJira();
  urlOf = async (key) => `https://8f2c1a9e-0000-4000-8000-000000000001.hello.atlassian-dev.net/x1/${key}-a1b2c3`;
  secretRead = async (k) => secrets.get(k);
  secrets.set(INTAKE_SECRET, SECRET);
  store.set(INTAKE_KEY, { projectKey: 'OPS', secretAt: 1 });
});

// --- who may send -----------------------------------------------------------------------------------------------

test('anything without the secret is refused before its body is read: no header, a wrong one, two, another scheme, no secret made', async (t) => {
  quiet(t);
  const refused = [
    { auth: null }, { auth: `Bearer ${SECRET}x` }, { auth: `Bearer ${SECRET.slice(0, -1)}` }, { auth: SECRET }, { auth: `Basic ${SECRET}` },
    { auth: `Bearer ${SECRET} ${SECRET}` }, { auth: 'Bearer ' }, { auth: `xBearer ${SECRET}` },
    { headers: { authorization: [`Bearer ${SECRET}`, `Bearer ${SECRET}`] } }, // sent twice
    { headers: { Authorization: [`Bearer ${SECRET}`], authorization: [`Bearer ${SECRET}`] } },
  ];
  for (const options of refused) assert.deepEqual(await post('not even JSON', options), { outputKey: 'unauthorized' }, JSON.stringify(options));
  secrets.clear(); // no secret made yet: everything is refused, even an empty bearer
  assert.deepEqual(await post('not even JSON'), { outputKey: 'unauthorized' });
  assert.deepEqual(await post('not even JSON', { auth: 'Bearer undefined' }), { outputKey: 'unauthorized' });
  assert.deepEqual(jira.seen.asked, []);
  assert.deepEqual([...store.keys()], [INTAKE_KEY], 'not even counted');
  // the header's name in any case, as one value or a list of one, and the scheme in any case
  secrets.set(INTAKE_SECRET, SECRET);
  for (const headers of [{ Authorization: [`Bearer ${SECRET}`] }, { AUTHORIZATION: `bearer ${SECRET}` }]) {
    assert.deepEqual(await post('not even JSON', { headers }), { outputKey: 'bad-request' });
  }
});

test('only a POST is taken, and a body over 2,000,000 bytes is refused before it is parsed, by its bytes', async (t) => {
  const { log } = quiet(t);
  assert.deepEqual(await post('{}', { method: 'GET' }), { outputKey: 'not-post' });
  assert.deepEqual(await post('é'.repeat(1_000_001)), { outputKey: 'too-large' }, '2,000,002 bytes in 1,000,001 characters');
  assert.deepEqual(await post('x'.repeat(2_000_000)), { outputKey: 'bad-request' }, 'at the limit: read, and refused as not JSON');
  assert.deepEqual(await index.intake({ ...request(''), body: undefined }, SITE), { outputKey: 'bad-request' }, 'no body');
  assert.equal(said(log).at(-1), 'sherlog intake refused the request has no body');
  assert.equal(said(log).at(-2), 'sherlog intake refused the body is not JSON');
});

test("each site's requests an hour are capped: past the share, refused before anything is read, and counted again next hour", async (t) => {
  quiet(t);
  const hour = new Date().toISOString().slice(0, 13);
  store.set('intake:usage', { hour, count: INTAKE_PER_HOUR - 1 });
  assert.deepEqual(await post(webhook('A', [alertOf('db', NOW - 60)])), { outputKey: 'accepted' });
  assert.deepEqual(store.get('intake:usage'), { hour, count: INTAKE_PER_HOUR });
  assert.deepEqual(await post(webhook('B', [alertOf('db', NOW - 60)])), { outputKey: 'rate-limited' });
  assert.deepEqual(await post(webhook('C', [alertOf('db', NOW - 60)])), { outputKey: 'rate-limited' }, 'still, and the count kept as it was');
  assert.deepEqual(store.get('intake:usage'), { hour, count: INTAKE_PER_HOUR });
  assert.equal(jira.seen.filed.length, 1);
  store.set('intake:usage', { hour: '2026-01-01T00', count: INTAKE_PER_HOUR });
  assert.deepEqual(await post(webhook('B', [alertOf('db', NOW - 60)])), { outputKey: 'accepted' });
  assert.deepEqual(store.get('intake:usage'), { hour, count: 1 });
});

test('a payload that is neither an Alertmanager webhook nor a document Sherlog can read is refused, and nothing is written', async (t) => {
  const { log } = quiet(t);
  const bad = [
    ['[]'], ['"text"'], ['null'], [{ ...webhook('A', [alertOf('db', NOW)]), version: '3' }],
    [{ ...webhook('A', [alertOf('db', NOW)]), groupKey: '' }], [{ ...webhook('A', [alertOf('db', NOW)]), groupKey: 'g'.repeat(2001) }],
    [webhook('A', [{ ...alertOf('db', NOW), status: 'pending' }])], [webhook('A', [{ ...alertOf('db', NOW), labels: null }])],
    [webhook('A', [null])], [webhook('A', [{ ...alertOf('db', NOW), startsAt: 'soon' }])],
    [{ ...DOC, format: 'sherlog-incident/2' }], [{ ...DOC, tick_seconds: 10 }], [{ ...DOC, extra: 1 }],
    [{ ...DOC, window: 'before', incident: 'OPS-7' }], [{ ...DOC, window: 'after', incident: 'ops-7' }],
    [DOC, { issue: ['OPS-7', 'OPS-8'] }], [DOC, { issue: ['OPS-'] }], [DOC, { issue: ['INC-7'] }], // not the intake's project
    [afterWindow(DOC, 'INC-7')], [DOC, { summary: ['a', 'b'] }], ['{'],
  ];
  for (const [body, query] of bad) assert.deepEqual(await post(body, { query }), { outputKey: 'bad-request' }, JSON.stringify(body).slice(0, 80));
  assert.deepEqual(jira.seen.asked, []);
  assert.deepEqual(pushed, []);
  assert.ok(said(log).every((line) => line.startsWith('sherlog intake refused ')));
  assert.ok(said(log).includes('sherlog intake refused INC-7 is not in OPS, the project picked for the alert intake'));
  assert.ok(said(log).includes('sherlog intake refused the telemetry was refused: unexpected field "extra"'));
  for (const why of ['?summary= was given 2 times', '?issue= was given 2 times', '?issue= must be a work item key, such as OPS-42', 'the body is not JSON',
    '"window" must be "after", for the 10 minutes after the rollback; the incident\'s own 10 minutes leave it out.',
    '"incident" must be the key of the incident these 10 minutes come after, such as OPS-42.']) {
    assert.ok(said(log).includes(`sherlog intake refused ${why}`), why);
  }
});
// --- Alertmanager ------------------------------------------------------------------------------------------------

test('a firing alert group files an incident in the picked project, titled from its earliest alert, investigated at once from the store', async (t) => {
  quiet(t);
  store.set('source', { url: DEMO_URL, config: null, auto: true, demo: true });
  const answer = await post(webhook('HighLatency', [alertOf('db', NOW - 120), alertOf('api', NOW - 300)]));
  assert.deepEqual(answer, { outputKey: 'accepted' });
  assert.deepEqual(jira.seen.asked.slice(0, 2).map((a) => [a.as, a.method, a.path]), [['app', 'GET', '/rest/api/3/issue/createmeta/OPS/issuetypes'],
    ['app', 'POST', '/rest/api/3/issue']]);
  const [filed] = jira.seen.filed;
  assert.deepEqual([filed.key, filed.summary, filed.issuetype, filed.labels], ['OPS-41', 'HighLatency: api p99 latency above 200 ms', { id: '10010' }, []]);
  const lines = filed.description.content.map((p) => p.content[0].text);
  assert.match(lines[0], /^HighLatency firing since \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC \(Alertmanager http:\/\/alertmanager:9093\)\.$/);
  assert.deepEqual(lines.slice(1), ['api has answered slowly for 2 minutes.', 'Labels: alertname=HighLatency, service=api, severity=page',
    'Sent to Sherlog by its alert intake: Sherlog investigates it from your monitoring by itself.']);
  // investigated as a new incident is: from the store, by automation, its start found from the store's alerts
  assert.equal(store.get('run:OPS-41').phase, 'queued');
  assert.equal(store.get('run:OPS-41').by, 'automation');
  assert.deepEqual(pushed.map((p) => [p.body.issueKey, p.body.request.kind, p.concurrency]), [['OPS-41', 'monitoring', { key: 'OPS-41', limit: 1 }]]);
  assert.ok(!jira.seen.asked.some((a) => a.path.includes('fields=issuetype')), 'its type and labels are known: Jira is not asked again');
});

test('two deliveries of one group at the same moment file one incident', async (t) => {
  quiet(t);
  const payload = webhook('HighLatency', [alertOf('db', NOW - 600)]);
  const answer = jira.answer;
  let second;
  jira.answer = async (p, o, as) => {
    if (String(p).includes('/createmeta/') && !second) second = await post(payload); // arrives while the first is filing
    return answer(p, o, as);
  };
  assert.deepEqual(await post(payload), { outputKey: 'accepted' });
  assert.deepEqual(second, { outputKey: 'accepted' });
  assert.deepEqual(jira.seen.filed.map((f) => f.key), ['OPS-41']);
});

test('repeats of a group already filed file nothing; its resolved notice lets it go, and its next outage is a new incident', async (t) => {
  quiet(t);
  const group = (alerts) => post(webhook('HighLatency', alerts));
  assert.deepEqual(await group([alertOf('db', NOW - 600)]), { outputKey: 'accepted' });
  assert.deepEqual(await group([alertOf('db', NOW - 600), alertOf('api', NOW - 500)]), { outputKey: 'accepted' });
  assert.deepEqual(await post(webhook('HighErrorRate', [alertOf('api', NOW - 400)])), { outputKey: 'accepted' });
  assert.deepEqual(jira.seen.filed.map((f) => f.key), ['OPS-41', 'OPS-42']);
  const records = () => [...store].filter(([k]) => k.startsWith('alert-group:'));
  assert.equal(records().length, 2);
  assert.match(records()[0][0], /^alert-group:[0-9a-f]{64}$/, 'the group key hashed: any group key makes a storage key');
  assert.equal(records()[0][1].issueKey, 'OPS-41');
  assert.deepEqual(await group([alertOf('db', NOW - 600, 'resolved')]), { outputKey: 'accepted' });
  assert.deepEqual(records().map(([, v]) => v.issueKey), ['OPS-42']);
  assert.deepEqual(await group([alertOf('db', NOW - 60)]), { outputKey: 'accepted' });
  assert.deepEqual(jira.seen.filed.map((f) => f.key), ['OPS-41', 'OPS-42', 'OPS-43']);
  // a resolved notice for a group never filed is taken, and does nothing
  assert.deepEqual(await post(webhook('Unknown', [alertOf('db', NOW, 'resolved')])), { outputKey: 'accepted' });
  assert.equal(jira.seen.filed.length, 3);
});

test('a group being filed this moment is not filed twice; a filing that died two minutes ago or more is filed again', async (t) => {
  quiet(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-05T09:30:00Z') });
  const payload = webhook('HighLatency', [alertOf('db', NOW - 600)]);
  await post(payload);
  const [key] = [...store.keys()].filter((k) => k.startsWith('alert-group:'));
  store.set(key, { filing: Date.now() - 2 * 60_000 + 1 });
  assert.deepEqual(await post(payload), { outputKey: 'accepted' });
  assert.equal(jira.seen.filed.length, 1);
  store.set(key, { filing: Date.now() - 2 * 60_000 });
  assert.deepEqual(await post(payload), { outputKey: 'accepted' });
  assert.deepEqual(jira.seen.filed.map((f) => f.key), ['OPS-41', 'OPS-42']);
  assert.equal(store.get(key).issueKey, 'OPS-42');
});

test('with no store to read, the incident says how to send its 10 minutes, and nothing is investigated yet', async (t) => {
  quiet(t);
  for (const source of [undefined, { url: DEMO_URL, demo: true, auto: false }]) {
    if (source) store.set('source', source);
    await post(webhook(`G${jira.seen.filed.length}`, [alertOf('db', NOW - 600)]));
    assert.equal(jira.seen.filed.at(-1).description.content.at(-1).content[0].text, 'Sent to Sherlog by its alert intake. Sherlog reads no '
      + "store for it: send its 10 minutes with scripts/push-incident.mjs --to-webtrigger, giving this work item's key with --issue.");
  }
  assert.deepEqual(pushed, []);
});

test('Jira refusing the incident answers 500 and lets the group go, so the retry files it; an Incident refused is filed as a Task labelled incident', async (t) => {
  const { error } = quiet(t);
  const payload = webhook('HighLatency', [alertOf('db', NOW - 600)]);
  jira.refuse['POST /rest/api/3/issue'] = [500, 500];
  assert.deepEqual(await post(payload), { outputKey: 'failed' });
  assert.equal([...store.keys()].filter((k) => k.startsWith('alert-group:')).length, 0);
  assert.match(said(error)[0], /^sherlog intake failed .*Jira answered 500 for a new work item in OPS/);
  jira.refuse['POST /rest/api/3/issue'] = [400];
  assert.deepEqual(await post(payload), { outputKey: 'accepted' });
  assert.equal(said(error).length, 1, 'the Incident refused, then filed as a Task: nothing to log');
  assert.deepEqual(jira.seen.filed.map((f) => [f.key, f.issuetype.id, f.labels]), [['OPS-41', '10002', ['incident']]]);
  // no type to file at all, or no project picked
  jira.refuse['GET /rest/api/3/issue/createmeta/OPS/issuetypes'] = [403];
  assert.deepEqual(await post(webhook('Other', [alertOf('db', NOW)])), { outputKey: 'failed' });
  assert.match(said(error).at(-1), /^sherlog intake failed .*Jira answered 403 for the work types of OPS\.$/);
  store.delete(INTAKE_KEY);
  assert.deepEqual(await post(webhook('Other', [alertOf('db', NOW)])), { outputKey: 'not-set-up' });
  store.set(INTAKE_KEY, { secretAt: 1 });
  assert.deepEqual(await post(webhook('Other', [alertOf('db', NOW)])), { outputKey: 'not-set-up' });
  assert.deepEqual(await post(DOC, { query: { issue: ['OPS-7'] } }), { outputKey: 'not-set-up' });
});

// --- a sherlog-incident/1 document ---------------------------------------------------------------------------------

test('a document for a work item is attached to it as the app and investigated as an attached file is', async (t) => {
  quiet(t);
  assert.deepEqual(await post(DOC, { query: { issue: ['OPS-7'] } }), { outputKey: 'accepted' });
  const [attached] = jira.seen.attachments;
  assert.equal(attached.on, 'OPS-7');
  assert.match(attached.name, /^sherlog-incident-\d{8}T\d{6}Z\.json$/);
  assert.equal(attached.type, 'application/json');
  assert.deepEqual(JSON.parse(jira.files.get(attached.id)), DOC);
  const sent = jira.seen.asked.find((a) => a.path.endsWith('/attachments'));
  assert.deepEqual([sent.as, sent.headers['X-Atlassian-Token'], sent.headers.Accept], ['app', 'no-check', 'application/json']);
  assert.match(sent.headers['Content-Type'], /^multipart\/form-data; boundary=sherlog-[0-9a-f]{32}$/);
  assert.equal(store.get('run:OPS-7').phase, 'queued');
  assert.deepEqual(pushed.map((p) => p.body.request), [{ kind: 'upload', attachmentId: attached.id }]);
  assert.equal(jira.seen.filed.length, 0);
});

test('a document for no work item files an incident in the picked project, titled as asked, and attaches it there', async (t) => {
  quiet(t);
  assert.deepEqual(await post(DOC, { query: { summary: ['Checkout is slow  \n since the deploy'] } }), { outputKey: 'accepted' });
  assert.deepEqual(jira.seen.filed.map((f) => [f.key, f.summary]), [['OPS-41', 'Checkout is slow since the deploy']]);
  assert.equal(jira.seen.filed[0].description.content[0].content[0].text,
    'Sent to Sherlog by its alert intake: Sherlog investigates the attached file by itself, inside Atlassian.');
  assert.equal(jira.seen.attachments[0].on, 'OPS-41');
  assert.deepEqual(pushed.map((p) => [p.body.issueKey, p.body.request.kind]), [['OPS-41', 'upload']]);
  await post(DOC, { query: { summary: [''] } });
  assert.match(jira.seen.filed[1].summary, /^Incident sent to Sherlog at \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC$/);
});

test("the 10 minutes after a rollback are attached to the incident they name and checked as an attached after-window is", async (t) => {
  quiet(t);
  jira.files.set('777', JSON.stringify(DOC)); // the incident's own file
  store.set('run:OPS-7', { phase: 'done', kind: 'upload', requestId: 'R', attachmentId: '777', rollbackKey: 'OPS-9', updatedAt: 1,
    verdict: { answer: 'cache', causes: [{ service: 'cache', verified: true }] } });
  // the same 10 minutes again: the fix check refuses it, in a comment where it was attached
  assert.deepEqual(await post(afterWindow(DOC, 'OPS-7')), { outputKey: 'accepted' });
  assert.equal(jira.seen.attachments[0].on, 'OPS-7');
  assert.match(jira.seen.attachments[0].name, /^sherlog-after-\d{8}T\d{6}Z\.json$/);
  assert.deepEqual(jira.seen.comments.map((c) => c.on), ['OPS-7']);
  assert.match(jira.seen.comments[0].text, /^Sherlog could not check the fix from sherlog-after-.*\.json: This file holds the incident's own 10 minutes again/);
  // on the rollback request, as ?issue= names it
  assert.deepEqual(await post(afterWindow(DOC, 'OPS-7'), { query: { issue: ['OPS-9'] } }), { outputKey: 'accepted' });
  assert.deepEqual(jira.seen.attachments.map((a) => a.on), ['OPS-7', 'OPS-9']);
  assert.equal(jira.seen.comments.length, 2);
  assert.deepEqual(pushed, [], 'never investigated');
});

test('a work item Jira will not attach to is refused; Jira failing otherwise answers 500', async (t) => {
  const { log, error } = quiet(t);
  jira.refuse['POST /rest/api/3/issue/OPS-7/attachments'] = [404, 403, 503];
  for (const outputKey of ['bad-request', 'bad-request', 'failed']) {
    assert.deepEqual(await post(DOC, { query: { issue: ['OPS-7'] } }), { outputKey });
  }
  assert.deepEqual(said(log), ['sherlog intake refused Jira answered 404 for OPS-7', 'sherlog intake refused Jira answered 403 for OPS-7']);
  assert.match(said(error)[0], /^sherlog intake failed .*Jira refused the attachment on OPS-7 \(503\)\.$/);
  assert.deepEqual(pushed, []);
});

// --- a resolved alert after the rollback ---------------------------------------------------------------------------

const END = 1_765_000_000;
/** An incident the intake filed for a firing group, answered from the demo store, its rollback request OPS-50 filed. */
async function filedFromAlert(run) {
  await post(webhook('HighLatency', [alertOf('db', NOW - 600)]));
  const { key } = jira.seen.filed.at(-1);
  store.set(`run:${key}`, { phase: 'done', kind: 'monitoring', requestId: 'R', updatedAt: 1, demo: true, end: END, rollbackKey: 'OPS-50',
    verdict: { answer: demoTruth(END).root, causes: [{ service: demoTruth(END).root, verified: true }] }, ...run });
  return key;
}
const resolve = () => post(webhook('HighLatency', [alertOf('db', NOW - 600, 'resolved')]));
const DONE = { name: 'Done', statusCategory: { key: 'done' } };

test('a resolved group whose rollback request is done checks the fix from the store, and says so on both', async (t) => {
  const { log } = quiet(t);
  const key = await filedFromAlert();
  jira.statusOf['OPS-50'] = DONE;
  assert.deepEqual(await resolve(), { outputKey: 'accepted' });
  const { fixCheck } = store.get(`run:${key}`);
  assert.deepEqual([fixCheck.cleared, fixCheck.method, fixCheck.auto], [true, 'replay', 'its alert']);
  assert.deepEqual(jira.seen.comments.map((c) => c.on), [key, 'OPS-50']);
  assert.match(jira.seen.comments[0].text, /^Checked by itself when its alert was resolved\. Demo store: Sherlog replayed the outage/);
  assert.ok(said(log).includes(`sherlog fix check on a resolved alert ${key} cleared`));
});

test('a resolved group checks nothing before the rollback request is done, for a run from a file, or once the fix is verified', async (t) => {
  const { error } = quiet(t);
  const IN_PROGRESS = { name: 'In progress', statusCategory: { key: 'indeterminate' } };
  const DECLINED = { name: 'Declined', statusCategory: { key: 'done' } };
  for (const [run, status] of [[{}, IN_PROGRESS], [{}, DECLINED], [{ kind: 'upload' }, DONE], [{ rollbackKey: undefined }, DONE],
    [{ fixCheck: { cleared: true } }, DONE]]) {
    const key = await filedFromAlert(run);
    jira.statusOf['OPS-50'] = status;
    assert.deepEqual(await resolve(), { outputKey: 'accepted' });
    assert.equal(store.get(`run:${key}`).fixCheck?.at, undefined, JSON.stringify([run, status]));
  }
  assert.deepEqual(jira.seen.comments, []);
  assert.deepEqual(error.mock.calls, []);
  // Jira failing to say the request's status: logged, and the notice still taken
  const key = await filedFromAlert();
  jira.refuse['GET /rest/api/3/issue/OPS-50?fields=status'] = [500];
  assert.deepEqual(await resolve(), { outputKey: 'accepted' });
  assert.equal(said(error).at(-1), `sherlog fix check on a resolved alert failed ${key} Error: Jira answered 500 for OPS-50.`);
});

test('a fix check the store cannot make is logged in its own words', async (t) => {
  const { log } = quiet(t);
  const key = await filedFromAlert({ demo: false });
  jira.statusOf['OPS-50'] = DONE;
  await resolve();
  assert.ok(said(log).includes(`sherlog fix check on a resolved alert ${key} Connect your monitoring first: a Jira admin can add it in Jira settings, Apps, Sherlog settings.`));
});

// --- Sherlog settings ----------------------------------------------------------------------------------------------

test("settings show a Jira admin the intake's address and project, never the secret, which is made, shown once and rotated", async (t) => {
  quiet(t);
  store.delete(INTAKE_KEY);
  secrets.clear();
  assert.deepEqual(await call('intake:get'), { url: 'https://8f2c1a9e-0000-4000-8000-000000000001.hello.atlassian-dev.net/x1/sherlog-intake-a1b2c3',
    projectKey: null, secretAt: null });
  const made = await call('intake:secret');
  assert.match(made.secret, /^[A-Za-z0-9_-]{43}$/, '32 random bytes');
  assert.ok(Math.abs(made.secretAt - Date.now()) < 5000);
  assert.equal(secrets.get(INTAKE_SECRET), made.secret);
  assert.deepEqual(await call('intake:get'), { url: (await call('intake:get')).url, projectKey: null, secretAt: made.secretAt });
  assert.ok(!JSON.stringify(await call('intake:get')).includes(made.secret));
  assert.deepEqual(await call('intake:save', { project: 'INC' }), { projectKey: 'INC' });
  assert.deepEqual(jira.seen.asked.map((a) => [a.as, a.path, a.headers]), [['app', '/rest/api/3/project/INC', { Accept: 'application/json', 'Content-Type': 'application/json' }]]);
  // kept under the names a later version reads: the project in 'intake', the secret as the Forge secret 'intake-secret'
  assert.deepEqual(store.get('intake'), { secretAt: made.secretAt, projectKey: 'INC' });
  assert.equal(secrets.get('intake-secret'), made.secret);
  // rotated: the old secret stops working at once
  const rotated = await call('intake:secret');
  assert.notEqual(rotated.secret, made.secret);
  assert.deepEqual(store.get(INTAKE_KEY), { secretAt: rotated.secretAt, projectKey: 'INC' });
  assert.deepEqual(await post(webhook('A', [alertOf('db', NOW)]), { auth: `Bearer ${made.secret}` }), { outputKey: 'unauthorized' });
  assert.deepEqual(await post(webhook('A', [alertOf('db', NOW)]), { auth: `Bearer ${rotated.secret}` }), { outputKey: 'accepted' });
  assert.deepEqual(jira.seen.filed.map((f) => f.key), ['INC-41']);
});

test('settings refuse anyone but a Jira admin, and a project Jira does not know; an address Forge cannot give is said as none', async (t) => {
  const { error } = quiet(t);
  for (const project of [undefined, '', 'ops', 'OPS-1']) {
    assert.deepEqual(await call('intake:save', { project }), { error: 'Give the key of the project new incidents are filed in, such as OPS.' });
  }
  assert.deepEqual(await defs['intake:save']({ context: {} }), { error: 'Give the key of the project new incidents are filed in, such as OPS.' }, 'no payload');
  assert.deepEqual(await call('intake:save', { project: 'NOPE' }), { error: 'Jira answered 404 for the project NOPE: check its key, and that Sherlog can see it.' });
  assert.deepEqual(store.get(INTAKE_KEY), { projectKey: 'OPS', secretAt: 1 });
  urlOf = async () => { throw new Error('Internal error occurred: Failed to get web trigger URL.'); };
  assert.equal((await call('intake:get')).url, null);
  assert.equal(said(error)[0], 'sherlog intake address not read Error: Internal error occurred: Failed to get web trigger URL.');
  admin = false;
  for (const name of ['intake:get', 'intake:save', 'intake:secret']) {
    assert.deepEqual(await call(name, { project: 'INC' }), { error: 'Only a Jira admin can set up the alert intake.' }, name);
  }
  assert.equal(secrets.get(INTAKE_SECRET), SECRET);
});

test('a failure inside is answered 500 and logged, never thrown', async (t) => {
  const { error } = quiet(t);
  secretRead = async () => { throw new Error('storage is down'); };
  assert.deepEqual(await post(DOC), { outputKey: 'failed' });
  assert.equal(said(error)[0], 'sherlog intake failed Error: storage is down');
});

test('every answer is one of the static outputs both manifests declare', () => {
  assert.deepEqual(Object.values(OUT).sort(), ['accepted', 'bad-request', 'failed', 'not-post', 'not-set-up', 'rate-limited', 'too-large', 'unauthorized']);
});

test('a project with no work type but sub-tasks, or a Task Jira refuses, answers 500 with why in the log', async (t) => {
  const { error } = quiet(t);
  const types = (issueTypes) => { jira.answer = ((answer) => async (p, o, as) => (String(p).includes('/createmeta/') ? ok({ issueTypes }) : answer(p, o, as)))(jira.answer); };
  types([{ id: '5', name: 'Sub-task', subtask: true }]);
  assert.deepEqual(await post(webhook('A', [alertOf('db', NOW)])), { outputKey: 'failed' });
  assert.match(said(error).at(-1), /^sherlog intake failed .*Sherlog can create no work type in OPS but sub-tasks\./);
  jira = fakeJira();
  types({ not: 'a list' });
  assert.deepEqual(await post(webhook('A', [alertOf('db', NOW)])), { outputKey: 'failed' });
  jira = fakeJira();
  types([{ id: '10002', name: 'Task', subtask: false }]); // no Incident type: a Task refused is not tried again
  jira.refuse['POST /rest/api/3/issue'] = [400];
  assert.deepEqual(await post(webhook('A', [alertOf('db', NOW)])), { outputKey: 'failed' });
  assert.equal(jira.seen.asked.filter((a) => a.method === 'POST').length, 1);
  assert.match(said(error).at(-1), /^sherlog intake failed .*Jira answered 400 for a new work item in OPS\.$/);
});

test('a request with no headers is refused, and one with no query parameters is read as having none', async (t) => {
  quiet(t);
  assert.deepEqual(await index.intake({ method: 'POST', body: '{}' }, SITE), { outputKey: 'unauthorized' });
  assert.deepEqual(await index.intake(undefined, SITE), { outputKey: 'not-post' });
  assert.deepEqual(await index.intake({ ...request(DOC), queryParameters: undefined }, SITE), { outputKey: 'accepted' });
  assert.deepEqual(jira.seen.filed.map((f) => f.key), ['OPS-41']);
});

test('a resolved alert whose fix check does not clear says so in the log', async (t) => {
  const { log } = quiet(t);
  const wrong = ['cart', 'checkout', 'payment'].find((s) => s !== demoTruth(END).root);
  const key = await filedFromAlert({ verdict: { answer: wrong, causes: [{ service: wrong, verified: true }] } });
  jira.statusOf['OPS-50'] = DONE;
  await resolve();
  assert.equal(store.get(`run:${key}`).fixCheck.cleared, false);
  assert.ok(said(log).includes(`sherlog fix check on a resolved alert ${key} not cleared`));
});
