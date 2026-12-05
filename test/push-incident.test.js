// scripts/push-incident.mjs as a person runs it, as its own process: a store and a Jira site answer it over HTTP on
// this machine as they really answer (Prometheus's query_range and query APIs; Jira REST v3's create metadata, create
// and attachments), every request it makes is kept and checked, and no output of any run holds the Jira token. The
// file it pushes is then investigated by the app's own upload path, against the app's own run from the same store, and
// the 10 minutes it pushes after the rollback are judged by the app's own fix check, against the store check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_ATTACHMENT_BYTES, afterWindow, maybeTelemetry, readAfterWindow } from '../src/auto.js';
import { findGraph, withGraph } from '../src/callgraph.js';
import { readDoc } from '../src/engine/incident.js';
import { withPreset } from '../src/presets.js';
import { readStore, runLocal, runStore, verifyFileFix, verifyStoreFix } from '../src/run.js';
import { answering, clock } from './store-fakes.js';

const SCRIPT = new URL('../scripts/push-incident.mjs', import.meta.url).pathname;
const EMAIL = 'oncall@example.com';
const TOKEN = 'ATATT3xFfGF0-test-token-never-printed';
const BASIC = `Basic ${Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64')}`;
const QUERIES = { latency_ms: 'q_latency', error_rate: 'q_errors', cpu_pct: 'q_cpu', memory_mb: 'q_memory' };
const METRIC_OF = Object.fromEntries(Object.entries(QUERIES).map(([m, q]) => [q, m]));
const CONFIG = { queries: QUERIES, service_label: 'service' };
const HOUR = 3600;
const nowSeconds = () => Math.floor(Date.now() / 1000);

// --- a store and a Jira site, on this machine ------------------------------------------------------------------

/** A server on a free local port: `answer(request)` gives [status, body, content type]; every request is kept. */
async function serverOf(t, answer) {
  const seen = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) };
    seen.push(request);
    const [status, body, type = 'application/json'] = answer(request);
    res.writeHead(status, { 'content-type': type }).end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

/** A port nothing listens on. */
async function closedPort(t) {
  const { url } = await serverOf(t, () => [200, {}]);
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return url.replace(/\d+$/, String(port));
}

const BASE = { latency_ms: 40, error_rate: 0.001, cpu_pct: 30, memory_mb: 512 };
const SLOWER = { db: 10, api: 2.5 }; // from the onset: db's latency, and api's, which calls it
/** What the store holds at unix time `t`: steady readings with a little movement, db slowing from `onset` on, until
    the rollback (`until`), if there is one. */
const holding = (service, metric, t, onset, until) => BASE[metric] * (1 + 0.03 * Math.sin(t / 13 + service.length))
  * (metric === 'latency_ms' && t >= onset && t < until ? SLOWER[service] ?? 1 : 1);
const EDGES = [['user', 'api'], ['api', 'db'], ['api', 'cache']];

/** A Prometheus-compatible store: query_range answers each service's samples from start to end at every step, as
    Prometheus aligns them; the service-graph query answers who calls whom; any other instant query is empty. */
function storeOf(t, onset, { services = ['api', 'db', 'cache'], label = 'service', metricOf = (q) => METRIC_OF[q], until = Infinity } = {}) {
  return serverOf(t, ({ url }) => {
    const { pathname, searchParams } = new URL(url, 'http://store');
    const query = searchParams.get('query');
    if (pathname === '/api/v1/query_range') {
      const [start, end, step] = ['start', 'end', 'step'].map((k) => parseFloat(searchParams.get(k)));
      const times = Array.from({ length: Math.floor((end - start) / step) + 1 }, (_, k) => start + k * step);
      const result = services.map((s) => ({ metric: { [label]: s }, values: times.map((at) => [at, String(holding(s, metricOf(query), at, onset, until))]) }));
      return [200, { status: 'success', data: { resultType: 'matrix', result } }];
    }
    if (pathname === '/api/v1/query') {
      const edges = query.includes('traces_service_graph_request_total') ? EDGES : [];
      return [200, { status: 'success', data: { resultType: 'vector', result: edges.map(([client, server]) => ({ metric: { client, server }, value: [0, '12'] })) } }];
    }
    return [404, '404 page not found', 'text/plain'];
  });
}

const TYPES = [{ id: '10001', name: 'Task', subtask: false }, { id: '10003', name: 'Sub-task', subtask: true }, { id: '10010', name: 'Incident', subtask: false }];

/** Jira Cloud's REST v3 as it answers an account that may do all of it; `over(request)` answers first when it gives
    an answer. Created work items are OPS-42, OPS-43, … */
function jiraOf(t, { types = TYPES, over = () => null } = {}) {
  let made = 41;
  return serverOf(t, (request) => {
    const own = over(request);
    if (own) return own;
    const { method, url } = request;
    if (method === 'GET' && url === '/rest/api/3/issue/createmeta/OPS/issuetypes') return [200, { issueTypes: types, maxResults: 50, startAt: 0, total: types.length }];
    if (method === 'POST' && url === '/rest/api/3/issue') {
      made += 1;
      return [201, { id: String(10000 + made), key: `OPS-${made}`, self: `https://example.atlassian.net/rest/api/3/issue/${10000 + made}` }];
    }
    if (method === 'POST' && /^\/rest\/api\/3\/issue\/OPS-\d+\/attachments$/.test(url)) {
      return [200, [{ id: '10200', filename: 'sherlog-incident.json', size: request.body.length, mimeType: 'application/json' }]];
    }
    return [404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'], errors: {} }];
  });
}

const jiraEnv = (site) => ({ JIRA_SITE: site, JIRA_EMAIL: EMAIL, JIRA_API_TOKEN: TOKEN });
const bodyOf = (request) => JSON.parse(request.body.toString('utf8'));
/** The multipart form Jira received, read as Jira reads it. */
const formOf = (request) => new Response(request.body, { headers: { 'content-type': request.headers['content-type'] } }).formData();
const ranges = (store) => store.seen.filter((r) => r.url.startsWith('/api/v1/query_range')).map((r) => new URL(r.url, 'http://store').searchParams);
const assertNoToken = (output) => assert.ok(!output.includes(TOKEN) && !output.includes(BASIC.slice(6)), 'the Jira token is never printed');

// --- the script, as its own process ----------------------------------------------------------------------------

function started(args, env) {
  const child = spawn(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', SCRIPT, ...args], { env: { PATH: process.env.PATH, ...env } });
  const out = { stdout: '', stderr: '' };
  child.stdout.on('data', (d) => { out.stdout += d; });
  child.stderr.on('data', (d) => { out.stderr += d; });
  return { child, out };
}

/** One run to its end: {code, stdout, stderr}. */
async function run(args, env = {}) {
  const { child, out } = started(args, env);
  const code = await new Promise((resolve) => child.on('close', resolve));
  assertNoToken(out.stdout + out.stderr);
  return { code, ...out };
}

/** The webhook receiver, running until the test ends: its URL, and its output so far. */
async function serving(t, args, env) {
  const { child, out } = started(args, env);
  const port = await new Promise((resolve, reject) => {
    child.stdout.on('data', () => { const m = out.stdout.match(/on port (\d+)/); if (m) resolve(m[1]); });
    child.on('close', () => reject(new Error(`the receiver stopped: ${out.stderr}`)));
  });
  t.after(() => { child.kill(); assertNoToken(out.stdout + out.stderr); });
  return { url: `http://127.0.0.1:${port}`, out };
}

const scratch = () => mkdtemp(join(tmpdir(), 'push-incident-'));
async function configFile(config) {
  const path = join(await scratch(), 'sherlog.json');
  await writeFile(path, JSON.stringify(config));
  return path;
}

const get = async (url) => (await fetch(url)).json();
/** The document the app builds from this store for the 10 minutes ending at `end`, as src/run.js runStore does with
    no calls in settings: its readStore, then the call graph from the store's service-graph metrics. */
async function appDocument(url, config, end) {
  const doc = await readStore({ url, config }, end, get);
  const found = await findGraph(url, Object.keys(doc.series), end, get, config.rename);
  return found?.calls ? withGraph(doc, found.calls) : doc;
}

// --- --out: the file is the app's own document ---------------------------------------------------------------

test('--out writes the document the app builds from the same store, and the app investigates it as it would its own run', async (t) => {
  const onset = nowSeconds() - HOUR;
  const store = await storeOf(t, onset);
  const out = join(await scratch(), 'incident.json');

  const { code, stdout } = await run(['--store', store.url, '--config', await configFile(CONFIG), '--at', String(onset), '--out', out]);

  assert.equal(code, 0);
  const text = await readFile(out, 'utf8');
  const doc = JSON.parse(text);
  assert.ok(Buffer.byteLength(text) <= MAX_ATTACHMENT_BYTES);
  assert.deepEqual(doc, await appDocument(store.url, CONFIG, onset + 300), 'the 10 minutes from 5 before --at to 5 after');
  assert.deepEqual(doc.calls, { api: ['db', 'cache'], cache: [], db: [] }, "the call graph found in the store's service-graph metrics");
  assert.equal(readDoc(doc).alarm, 61);
  // the app's upload path on the file, and its monitoring path on the store: the model is asked the same, and the
  // first look, the verdict and the charted reading are the same
  const [asked, askedFile] = [[], []];
  const fromStore = await runStore({ url: store.url, config: CONFIG }, onset + 300, answering('db', 'latency_ms', { requests: asked }), get, null, async () => {}, clock());
  const fromFile = await runLocal(doc, answering('db', 'latency_ms', { requests: askedFile }), async () => {}, clock(), 'upload');
  assert.deepEqual(askedFile, asked);
  assert.deepEqual([fromFile.firstLook, fromFile.verdict, fromFile.reading], [fromStore.firstLook, fromStore.verdict, fromStore.reading]);
  assert.deepEqual([fromFile.firstLook.by, fromFile.firstLook.suspects[0].service, fromFile.verdict.answer], ['graph', 'db', 'db']);
  assert.match(stdout, /3 services, the 10 minutes to .* UTC, alarm at /);
});

test("a preset's queries are what is asked, by the label chosen, with the store's token; calls from the config replace the graph lookup", async (t) => {
  const onset = nowSeconds() - HOUR;
  const preset = withPreset({}, 'opentelemetry', 'service_name').queries;
  const metricOf = (q) => Object.keys(preset).find((m) => preset[m] === q);
  const store = await storeOf(t, onset, { label: 'service_name', metricOf });
  const calls = { api: ['db'], db: [], cache: [] };
  const out = join(await scratch(), 'incident.json');

  const { code } = await run(['--store', store.url, '--preset', 'opentelemetry', '--label', 'service_name', '--config', await configFile({ calls }), '--at', String(onset), '--out', out],
    { STORE_TOKEN: 'glc_store_token' });

  assert.equal(code, 0);
  assert.deepEqual(ranges(store).map((p) => p.get('query')), Object.values(preset));
  assert.ok(store.seen.every((r) => r.headers.authorization === 'Bearer glc_store_token'));
  assert.ok(store.seen.every((r) => r.url.startsWith('/api/v1/query_range')), 'no service-graph lookup when calls are given');
  assert.deepEqual(JSON.parse(await readFile(out, 'utf8')).calls, calls);
});

// --- Jira ------------------------------------------------------------------------------------------------------

test('--issue attaches the file as Jira takes one: POST to its attachments, no-check, Basic auth, the file in a "file" part', async (t) => {
  const onset = nowSeconds() - HOUR;
  const store = await storeOf(t, onset);
  const jira = await jiraOf(t);

  const { code, stdout } = await run(['--store', store.url, '--config', await configFile(CONFIG), '--at', String(onset), '--issue', 'OPS-7'], jiraEnv(jira.url));

  assert.equal(code, 0);
  assert.equal(jira.seen.length, 1);
  const [sent] = jira.seen;
  assert.equal(sent.method, 'POST');
  assert.equal(sent.url, '/rest/api/3/issue/OPS-7/attachments');
  assert.equal(sent.headers['x-atlassian-token'], 'no-check');
  assert.equal(sent.headers.authorization, BASIC);
  assert.match(sent.headers['content-type'], /^multipart\/form-data; boundary=/);
  const file = (await formOf(sent)).get('file');
  assert.ok(typeof file !== 'string');
  assert.match(file.name, /^sherlog-incident-\d{8}T\d{6}Z\.json$/);
  assert.equal(file.type, 'application/json');
  assert.ok(maybeTelemetry({ id: '10200', issueId: '10007', fileName: file.name, size: file.size }), "the app's attachment trigger reads it");
  assert.deepEqual(JSON.parse(await file.text()), await appDocument(store.url, CONFIG, onset + 300));
  assert.ok(store.seen.every((r) => r.headers.authorization === undefined), 'nothing of Jira goes to the store');
  assert.match(stdout, /Attached sherlog-incident-.*\.json to OPS-7 .*\/browse\/OPS-7/);
});

test('--project files an Incident with the summary and a description, then attaches the file to it', async (t) => {
  const onset = nowSeconds() - HOUR;
  const store = await storeOf(t, onset);
  const jira = await jiraOf(t);

  const { code, stdout } = await run(['--store', store.url, '--config', await configFile(CONFIG), '--at', String(onset), '--project', 'OPS', '--summary', 'Checkout is slow'], jiraEnv(jira.url));

  assert.equal(code, 0);
  assert.deepEqual(jira.seen.map((r) => `${r.method} ${r.url}`), ['GET /rest/api/3/issue/createmeta/OPS/issuetypes', 'POST /rest/api/3/issue', 'POST /rest/api/3/issue/OPS-42/attachments']);
  assert.ok(jira.seen.every((r) => r.headers.authorization === BASIC));
  const created = jira.seen[1];
  assert.equal(created.headers['content-type'], 'application/json');
  const { fields } = bodyOf(created);
  assert.deepEqual({ ...fields, description: undefined }, { project: { key: 'OPS' }, issuetype: { id: '10010' }, summary: 'Checkout is slow', labels: [], description: undefined });
  assert.equal(fields.description.type, 'doc');
  assert.match(fields.description.content[0].content[0].text, /^Sherlog for Jira investigates the attached sherlog-incident-.*\.json by itself/);
  assert.deepEqual(JSON.parse(await (await formOf(jira.seen[2])).get('file').text()), await appDocument(store.url, CONFIG, onset + 300));
  assert.match(stdout, /Filed OPS-42 \(Incident\): Checkout is slow/);
});

test('a project with no Incident type gets a Task labelled incident, as the app files its demo incident', async (t) => {
  const store = await storeOf(t, nowSeconds() - HOUR);
  const jira = await jiraOf(t, { types: TYPES.filter((type) => type.name !== 'Incident') });

  const { code } = await run(['--store', store.url, '--config', await configFile(CONFIG), '--project', 'OPS'], jiraEnv(jira.url));

  assert.equal(code, 0);
  const { fields } = bodyOf(jira.seen[1]);
  assert.deepEqual([fields.issuetype, fields.labels], [{ id: '10001' }, ['incident']]);
  assert.match(fields.summary, /^Incident from \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC$/);
});

test('an Incident refused for its own required fields is filed again as a Task labelled incident', async (t) => {
  const store = await storeOf(t, nowSeconds() - HOUR);
  const refused = (r) => r.url === '/rest/api/3/issue' && bodyOf(r).fields.issuetype.id === '10010'
    && [400, { errorMessages: [], errors: { customfield_10050: 'Affected services is required.' } }];
  const jira = await jiraOf(t, { over: refused });

  const { code, stderr } = await run(['--store', store.url, '--config', await configFile(CONFIG), '--project', 'OPS'], jiraEnv(jira.url));

  assert.equal(code, 0);
  const filed = jira.seen.filter((r) => r.url === '/rest/api/3/issue').map((r) => bodyOf(r).fields);
  assert.deepEqual(filed.map((f) => [f.issuetype.id, f.labels]), [['10010', []], ['10001', ['incident']]]);
  assert.equal(jira.seen.at(-1).url, '/rest/api/3/issue/OPS-42/attachments');
  assert.match(stderr, /Affected services is required/);
});

// --- after the rollback: the 10 minutes after it, for the app's fix check --------------------------------------------

test("--after attaches the 10 minutes to now as the incident's after-window, and the app judges it with the incident's file as it judges two reads of the store", async (t) => {
  const onset = nowSeconds() - HOUR;
  for (const [until, cleared] of [[nowSeconds() - HOUR / 2, true], [Infinity, false]]) {
    const store = await storeOf(t, onset, { until });
    const jira = await jiraOf(t);
    const args = ['--store', store.url, '--config', await configFile(CONFIG)];
    const incident = await run([...args, '--at', String(onset), '--issue', 'OPS-7'], jiraEnv(jira.url));
    const before = nowSeconds();

    const { code, stdout } = await run([...args, '--after', '--issue', 'OPS-7'], jiraEnv(jira.url));

    assert.deepEqual([incident.code, code], [0, 0]);
    const end = Number(ranges(store).at(-1).get('end')) - 5;
    assert.ok(Number.isInteger(end) && end >= before && end <= nowSeconds(), 'the 10 minutes to now, to the second');
    assert.equal(jira.seen.length, 2);
    const sent = jira.seen[1];
    assert.deepEqual([sent.method, sent.url, sent.headers['x-atlassian-token'], sent.headers.authorization],
      ['POST', '/rest/api/3/issue/OPS-7/attachments', 'no-check', BASIC]);
    const file = (await formOf(sent)).get('file');
    assert.ok(typeof file !== 'string');
    assert.match(file.name, /^sherlog-after-\d{8}T\d{6}Z\.json$/);
    assert.equal(file.type, 'application/json');
    assert.ok(maybeTelemetry({ id: '10201', issueId: '10007', fileName: file.name, size: file.size }), "the app's attachment trigger reads it");
    const doc = JSON.parse(await file.text());
    assert.deepEqual(doc, afterWindow(await appDocument(store.url, CONFIG, end), 'OPS-7'));
    const read = readAfterWindow(doc);
    assert.equal(read.incident, 'OPS-7');
    // the app's check on the two files pushed, and its check on two reads of the same store: the same answer
    const pushedIncident = JSON.parse(await (await formOf(jira.seen[0])).get('file').text());
    const fromFiles = verifyFileFix(pushedIncident, read.doc);
    assert.deepEqual(fromFiles, { ...(await verifyStoreFix({ url: store.url, config: CONFIG }, onset + 300, end, get)), method: 'upload' });
    assert.equal(fromFiles.cleared, cleared);
    if (!cleared) assert.deepEqual(fromFiles.still_abnormal, ['api latency_ms', 'db latency_ms']);
    assert.match(stdout, /^Attached sherlog-after-.*\.json to OPS-7 \(3 services, .*\), the 10 minutes after the rollback; Sherlog checks the fix by itself: http:.*\/browse\/OPS-7\n$/);
  }
});

// --- Alertmanager ------------------------------------------------------------------------------------------------

/** One alert as Alertmanager's v4 webhook carries it. */
const alertOf = (service, startsAt, { status = 'firing', name = 'HighLatency' } = {}) => ({
  status, labels: { alertname: name, service, severity: 'page' },
  annotations: { summary: `${service} p99 latency above 200 ms`, description: `${service} has answered slowly for 2 minutes.` },
  startsAt: new Date(startsAt * 1000).toISOString(), endsAt: status === 'firing' ? '0001-01-01T00:00:00Z' : new Date().toISOString(),
  generatorURL: 'http://prometheus:9090/graph?g0.expr=histogram_quantile%280.99%2C...%29&g0.tab=1', fingerprint: `${service}7f3c2a9e1b4d`,
});
/** Alertmanager's webhook payload (version 4) for one notification of the alert group `group`. */
const webhook = (group, alerts) => ({
  receiver: 'sherlog', status: alerts.some((a) => a.status === 'firing') ? 'firing' : 'resolved', alerts,
  groupLabels: { alertname: group }, commonLabels: { alertname: group, severity: 'page' }, commonAnnotations: {},
  externalURL: 'http://alertmanager:9093', version: '4', groupKey: `{}/{severity="page"}:{alertname="${group}"}`, truncatedAlerts: 0,
});
const post = async (url, payload, headers = {}) => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof payload === 'string' ? payload : JSON.stringify(payload) });
  return { status: res.status, body: await res.json() };
};

test("--serve files an incident for a firing alert group, titled from its earliest alert, with the 10 minutes from 5 before that alert's start", async (t) => {
  const onset = nowSeconds() - HOUR / 2;
  const store = await storeOf(t, onset);
  const jira = await jiraOf(t);
  const receiver = await serving(t, ['--store', store.url, '--config', await configFile(CONFIG), '--project', 'OPS', '--serve', '0'], jiraEnv(jira.url));

  const answer = await post(receiver.url, webhook('HighLatency', [alertOf('db', onset + 60), alertOf('api', onset)]));

  assert.deepEqual(answer, { status: 200, body: { key: 'OPS-42' } });
  assert.deepEqual(ranges(store).map((p) => [Number(p.get('start')), Number(p.get('end'))]), Array(4).fill([onset + 300 - 605, onset + 300 + 5]));
  const { fields } = bodyOf(jira.seen[1]);
  assert.equal(fields.summary, 'HighLatency: api p99 latency above 200 ms');
  assert.deepEqual(fields.issuetype, { id: '10010' });
  const said = fields.description.content.map((p) => p.content[0].text);
  assert.match(said[0], /^HighLatency firing since .* UTC \(Alertmanager http:\/\/alertmanager:9093\)\.$/);
  assert.equal(said[1], 'api has answered slowly for 2 minutes.');
  assert.equal(said[2], 'Labels: alertname=HighLatency, service=api, severity=page');
  const file = (await formOf(jira.seen[2])).get('file');
  assert.deepEqual(JSON.parse(await file.text()), await appDocument(store.url, CONFIG, onset + 300));
  assert.match(receiver.out.stdout, /OPS-42: HighLatency: api p99 latency above 200 ms\. Attached /);
});

test('--serve files one incident per alert group: repeats file nothing, and a resolved group fires anew as a new incident', async (t) => {
  const onset = nowSeconds() - HOUR / 2;
  const store = await storeOf(t, onset);
  const jira = await jiraOf(t);
  const receiver = await serving(t, ['--store', store.url, '--config', await configFile(CONFIG), '--project', 'OPS', '--serve', '0'], jiraEnv(jira.url));
  const created = () => jira.seen.filter((r) => r.url === '/rest/api/3/issue').length;

  const first = await post(receiver.url, webhook('HighLatency', [alertOf('db', onset)]));
  const repeat = await post(receiver.url, webhook('HighLatency', [alertOf('db', onset), alertOf('api', onset + 30)]));
  const other = await post(receiver.url, webhook('HighErrorRate', [alertOf('api', onset + 90, { name: 'HighErrorRate' })]));
  const afterTwo = created();
  const resolved = await post(receiver.url, webhook('HighLatency', [alertOf('db', onset, { status: 'resolved' })]));
  const again = await post(receiver.url, webhook('HighLatency', [alertOf('db', onset + 600)]));

  assert.deepEqual([first, repeat, other].map((a) => a.body), [{ key: 'OPS-42' }, { key: 'OPS-42', already: true }, { key: 'OPS-43' }]);
  assert.equal(afterTwo, 2);
  assert.deepEqual(resolved, { status: 200, body: { filed: null, why: 'no firing alerts' } });
  assert.deepEqual(again.body, { key: 'OPS-44' });
  assert.equal(created(), 3);
});

test('--serve reads an alert that began under 5 minutes ago up to now, never past it', async (t) => {
  const startsAt = nowSeconds() - 60;
  const store = await storeOf(t, startsAt);
  const jira = await jiraOf(t);
  const receiver = await serving(t, ['--store', store.url, '--config', await configFile(CONFIG), '--project', 'OPS', '--serve', '0'], jiraEnv(jira.url));

  const before = Date.now() / 1000;
  const answer = await post(receiver.url, webhook('HighLatency', [alertOf('db', startsAt)]));
  const after = Date.now() / 1000;

  assert.equal(answer.status, 200);
  const ends = ranges(store).map((p) => Number(p.get('end')) - 5);
  assert.ok(ends.every((end) => end >= before - 0.001 && end <= after && end < startsAt + 300), `read to ${ends[0]}, now was ${before} to ${after}`);
});

test('--serve refuses what is not an Alertmanager webhook, or lacks its bearer token, and files nothing', async (t) => {
  const store = await storeOf(t, nowSeconds() - HOUR);
  const jira = await jiraOf(t);
  const receiver = await serving(t, ['--store', store.url, '--config', await configFile(CONFIG), '--project', 'OPS', '--serve', '0'],
    { ...jiraEnv(jira.url), WEBHOOK_TOKEN: 'hook-secret' });
  const auth = { authorization: 'Bearer hook-secret' };

  const asGet = await fetch(receiver.url);
  const noToken = await post(receiver.url, webhook('HighLatency', [alertOf('db', nowSeconds() - HOUR)]));
  const wrongToken = await post(receiver.url, webhook('HighLatency', [alertOf('db', nowSeconds() - HOUR)]), { authorization: 'Bearer hook-secrets' });
  const notJson = await post(receiver.url, 'alert!', auth);
  const oldVersion = await post(receiver.url, { ...webhook('HighLatency', [alertOf('db', nowSeconds() - HOUR)]), version: '3' }, auth);
  const noStart = await post(receiver.url, webhook('HighLatency', [{ ...alertOf('db', 0), startsAt: 'soon' }]), auth);

  assert.equal(asGet.status, 405);
  assert.deepEqual([noToken.status, wrongToken.status], [401, 401]);
  assert.deepEqual([notJson, oldVersion, noStart].map((a) => [a.status, a.body.error]), [[400, 'the payload is not JSON'],
    [400, 'expected an Alertmanager webhook payload (version "4", or "1" from Grafana alerting, with groupKey and alerts)'], [400, 'a firing alert has no readable startsAt']]);
  assert.deepEqual([jira.seen, store.seen], [[], []]);
  const filed = await post(receiver.url, webhook('HighLatency', [alertOf('db', nowSeconds() - HOUR)]), auth);
  assert.deepEqual(filed.body, { key: 'OPS-42' });
});

test('--serve answers 500 when the store is down, so Alertmanager sends it again, and files nothing meanwhile', async (t) => {
  const jira = await jiraOf(t);
  const receiver = await serving(t, ['--store', await closedPort(t), '--config', await configFile(CONFIG), '--project', 'OPS', '--serve', '0'], jiraEnv(jira.url));

  const answer = await post(receiver.url, webhook('HighLatency', [alertOf('db', nowSeconds() - HOUR)]));

  assert.equal(answer.status, 500);
  assert.match(answer.body.error, /could not reach the store at http:\/\/127\.0\.0\.1:\d+ .*run this where the store is reachable/);
  assert.deepEqual(jira.seen, []);
});

test('--serve attaches a retried group to the incident it already filed when Jira refused the attachment the first time', async (t) => {
  const onset = nowSeconds() - HOUR / 2;
  const store = await storeOf(t, onset);
  let refusedOnce = false;
  const once = (r) => r.url.endsWith('/attachments') && !refusedOnce && (refusedOnce = true) && [500, { errorMessages: ['Internal server error'], errors: {} }];
  const jira = await jiraOf(t, { over: once });
  const receiver = await serving(t, ['--store', store.url, '--config', await configFile(CONFIG), '--project', 'OPS', '--serve', '0'], jiraEnv(jira.url));
  const payload = webhook('HighLatency', [alertOf('db', onset)]);

  const first = await post(receiver.url, payload);
  const retried = await post(receiver.url, payload);

  assert.deepEqual(first, { status: 500, body: { error: 'Jira refused the attachment on OPS-42 (500): Internal server error' } });
  assert.deepEqual(retried, { status: 200, body: { key: 'OPS-42' } });
  assert.deepEqual(jira.seen.map((r) => `${r.method} ${r.url}`), ['GET /rest/api/3/issue/createmeta/OPS/issuetypes', 'POST /rest/api/3/issue',
    'POST /rest/api/3/issue/OPS-42/attachments', 'POST /rest/api/3/issue/OPS-42/attachments']);
});

/** Waits until `holds()`, checking every 20 ms, for at most 10 s. */
async function until(holds) {
  const deadline = Date.now() + 10_000;
  while (!holds()) {
    if (Date.now() > deadline) throw new Error('waited 10 s');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// statuses as Jira gives them on a linked work item, Jira Service Management's change workflow among them
const category = (key, name) => ({ id: { indeterminate: 4, done: 3 }[key], key, colorName: key === 'done' ? 'green' : 'yellow', name });
const OPEN = { name: 'Implementing', id: '10100', statusCategory: category('indeterminate', 'In Progress') };
const DECLINED = { name: 'Declined', id: '10101', statusCategory: category('done', 'Done') };
const COMPLETED = { name: 'Completed', id: '10102', statusCategory: category('done', 'Done') };
const RELATES = { id: '10003', name: 'Relates', inward: 'relates to', outward: 'relates to' };
const linked = (key, summary, status) => ({ id: String(10000 + Number(key.split('-')[1])), key, fields: { summary, status, issuetype: { name: 'Change' } } });

test('--serve attaches the after-window once the rollback request the app filed is done: not while it is open or declined, and not twice', async (t) => {
  const onset = nowSeconds() - HOUR / 2;
  const store = await storeOf(t, onset);
  let request = null; // the status of the rollback request linked to OPS-42, once the app has filed it
  const links = () => [{ id: '20001', type: RELATES, outwardIssue: linked('OPS-50', 'Upgrade the load balancer', COMPLETED) },
    ...(request ? [{ id: '20002', type: RELATES, inwardIssue: linked('OPS-43', 'Roll back db: root cause of OPS-42 (Sherlog)', request) }] : [])];
  const asked = ({ method, url }) => method === 'GET' && url === '/rest/api/3/issue/OPS-42?fields=issuelinks'
    && [200, { id: '10042', key: 'OPS-42', fields: { issuelinks: links() } }];
  const jira = await jiraOf(t, { over: asked });
  const receiver = await serving(t, ['--store', store.url, '--config', await configFile(CONFIG), '--project', 'OPS', '--serve', '0', '--poll', '0.1'], jiraEnv(jira.url));
  const polls = () => jira.seen.filter(asked).length;
  const attached = () => jira.seen.filter((r) => r.url === '/rest/api/3/issue/OPS-42/attachments');
  const twoMorePolls = async () => { const seen = polls(); await until(() => polls() >= seen + 2); };

  assert.deepEqual((await post(receiver.url, webhook('HighLatency', [alertOf('db', onset)]))).body, { key: 'OPS-42' });
  await twoMorePolls(); // no request filed yet
  request = OPEN;
  await twoMorePolls();
  request = DECLINED; // in the done category, but not carried out
  await twoMorePolls();
  assert.equal(attached().length, 1, "only the incident's own 10 minutes so far");
  request = COMPLETED;
  await until(() => attached().length === 2);
  const asking = polls();
  const end = Number(ranges(store).at(-1).get('end')) - 5;
  await new Promise((resolve) => setTimeout(resolve, 500)); // five polls' time

  assert.equal(attached().length, 2, 'pushed once');
  assert.equal(polls(), asking, 'and OPS-42 is no longer asked about');
  assert.ok(jira.seen.every((r) => r.headers.authorization === BASIC));
  const file = (await formOf(attached()[1])).get('file');
  assert.match(file.name, /^sherlog-after-\d{8}T\d{6}Z\.json$/);
  assert.deepEqual(JSON.parse(await file.text()), afterWindow(await appDocument(store.url, CONFIG, end), 'OPS-42'));
  assert.match(receiver.out.stdout, /\nOPS-42: its rollback request OPS-43 is done\. Attached sherlog-after-.*\.json \(3 services, .*\), the 10 minutes after it; Sherlog checks the fix: /);
});

test('--serve on a port already in use says so and stops', async (t) => {
  const taken = createServer();
  await new Promise((resolve) => taken.listen(0, resolve));
  t.after(() => new Promise((resolve) => taken.close(resolve)));
  const port = String(taken.address().port);

  const { code, stderr } = await run(['--store', 'http://prometheus:9090', '--config', await configFile(CONFIG), '--project', 'OPS', '--serve', port], jiraEnv('https://example.atlassian.net'));

  assert.equal(code, 1);
  assert.equal(stderr, `push-incident: could not listen on port ${port} (EADDRINUSE); pick another with --serve\n`);
});

// --- what goes wrong, in words a person can act on -----------------------------------------------------------------

test('a store that cannot be reached is named, with what to do, and nothing is sent to Jira', async (t) => {
  const jira = await jiraOf(t);

  const { code, stderr } = await run(['--store', await closedPort(t), '--config', await configFile(CONFIG), '--issue', 'OPS-7'], jiraEnv(jira.url));

  assert.equal(code, 1);
  assert.match(stderr, /^push-incident: Reading your monitoring failed: could not reach the store at http:\/\/127\.0\.0\.1:\d+ \(.*ECONNREFUSED.*\); run this where the store is reachable, and check --store\n$/);
  assert.deepEqual(jira.seen, []);
});

test("a query the store refuses is quoted as the store words it, and a 401 points at STORE_TOKEN", async (t) => {
  const badQuery = await serverOf(t, () => [400, { status: 'error', errorType: 'bad_data', error: 'invalid parameter "query": 1:9: parse error: unexpected ")"' }]);
  const locked = await serverOf(t, () => [401, 'Unauthorized', 'text/plain']);
  const args = ['--config', await configFile(CONFIG), '--out', join(await scratch(), 'incident.json')];

  const [bad, unauthorized] = [await run(['--store', badQuery.url, ...args]), await run(['--store', locked.url, ...args], { STORE_TOKEN: 'expired' })];

  assert.equal(bad.stderr, 'push-incident: Reading your monitoring failed: the store answered 400: invalid parameter "query": 1:9: parse error: unexpected ")"\n');
  assert.equal(unauthorized.stderr, 'push-incident: Reading your monitoring failed: the store answered 401: check STORE_TOKEN\n');
  assert.deepEqual([bad.code, unauthorized.code], [1, 1]);
});

test("Jira's 401 says to check the email and API token, and its 403 names the permission, never printing the token", async (t) => {
  const onset = nowSeconds() - HOUR;
  const store = await storeOf(t, onset);
  const unauthorized = await jiraOf(t, { over: () => [401, 'Client must be authenticated to access this resource.', 'text/plain'] });
  const forbidden = await jiraOf(t, { over: () => [403, { errorMessages: ['You do not have permission to create attachments for this issue.'], errors: {} }] });
  const args = ['--store', store.url, '--config', await configFile(CONFIG), '--at', String(onset), '--issue', 'OPS-7'];

  const [one, three] = [await run(args, jiraEnv(unauthorized.url)), await run(args, jiraEnv(forbidden.url))];

  assert.deepEqual([one.code, three.code], [1, 1]);
  assert.equal(one.stderr, 'push-incident: Jira refused the attachment on OPS-7 (401): check JIRA_EMAIL and JIRA_API_TOKEN: the token must be an API token of that account\n');
  assert.equal(three.stderr, 'push-incident: Jira refused the attachment on OPS-7 (403): the account in JIRA_EMAIL needs the Create attachments permission there '
    + '(You do not have permission to create attachments for this issue.)\n');
});

test("a document over the app's attachment limit is refused before anything is written or sent", async (t) => {
  const onset = nowSeconds() - HOUR;
  const store = await storeOf(t, onset, { services: Array.from({ length: 400 }, (_, i) => `svc-${i}`) });
  const jira = await jiraOf(t);
  const out = join(await scratch(), 'incident.json');
  const args = ['--store', store.url, '--config', await configFile(CONFIG), '--at', String(onset)];

  const written = await run([...args, '--out', out]);
  const sent = await run([...args, '--issue', 'OPS-7'], jiraEnv(jira.url));

  for (const { code, stderr } of [written, sent]) {
    assert.equal(code, 1);
    assert.match(stderr, /^push-incident: the document is [\d,]+ bytes, over the 2,000,000 the app reads from an attachment: narrow the queries to the services of one system \(2 to 80\)/);
  }
  await assert.rejects(access(out));
  assert.deepEqual(jira.seen, []);
});

// --- --to-webtrigger: the app's alert intake, with no Jira API token ------------------------------------------------

const INTAKE_SECRET = 'q8V3t1Zr0Kc9Lm2Xp7Wn4Ys6Ab5Cd8Ef0Gh1Ij2Kl3';
const ACCEPTED = 'Accepted. Sherlog files or investigates it inside Atlassian.'; // the manifest's static output
/** The app's web trigger, answering every POST with `status` and its static words. */
const intakeOf = (t, status = 202, words = ACCEPTED) => serverOf(t, () => [status, words, 'text/plain']);

test("--to-webtrigger sends the app's own document to the alert intake with its secret, and no Jira token: for a work item, as a new incident, and after the rollback", async (t) => {
  const onset = nowSeconds() - HOUR;
  const store = await storeOf(t, onset);
  const intake = await intakeOf(t);
  const env = { SHERLOG_INTAKE_SECRET: ` ${INTAKE_SECRET}\n` };
  const base = ['--store', store.url, '--config', await configFile(CONFIG), '--to-webtrigger', `${intake.url}/x1/abc`];

  const forIssue = await run([...base, '--at', String(onset), '--issue', 'OPS-7'], env);
  const asNew = await run([...base, '--at', String(onset), '--summary', 'Checkout is slow'], env);
  const after = await run([...base, '--after', '--issue', 'OPS-7'], env);

  assert.deepEqual([forIssue.code, asNew.code, after.code], [0, 0, 0]);
  assert.deepEqual(intake.seen.map((r) => [r.method, r.url]), [['POST', '/x1/abc?issue=OPS-7'], ['POST', '/x1/abc?summary=Checkout+is+slow'], ['POST', '/x1/abc']]);
  for (const r of intake.seen) {
    assert.equal(r.headers.authorization, `Bearer ${INTAKE_SECRET}`);
    assert.equal(r.headers['content-type'], 'application/json');
  }
  const doc = await appDocument(store.url, CONFIG, onset + 300);
  assert.deepEqual([bodyOf(intake.seen[0]), bodyOf(intake.seen[1])], [doc, doc]);
  const afterDoc = bodyOf(intake.seen[2]);
  assert.deepEqual([afterDoc.window, afterDoc.incident], ['after', 'OPS-7']);
  assert.ok(Buffer.byteLength(intake.seen[2].body) <= MAX_ATTACHMENT_BYTES);
  assert.match(forIssue.stdout, /^Sent sherlog-incident-\d{8}T\d{6}Z\.json \(3 services, .*\) to Sherlog's alert intake: it is attached to OPS-7 and investigated by itself\.\n$/);
  assert.match(asNew.stdout, /^Sent sherlog-incident-.*\.json \(3 services, .*\) to Sherlog's alert intake: it files an incident in the project picked in Sherlog settings, and investigates it by itself\.\n$/);
  assert.match(after.stdout, /^Sent sherlog-after-.*\.json \(3 services, .*\) to Sherlog's alert intake, the 10 minutes after the rollback: Sherlog checks the fix of OPS-7 by itself\.\n$/);
  for (const out of [forIssue, asNew, after]) assert.ok(!(out.stdout + out.stderr).includes(INTAKE_SECRET), 'the secret is never printed');
});

test("--to-webtrigger says the intake's own words when it refuses, and needs its secret, an https address, and no Jira modes", async (t) => {
  const onset = nowSeconds() - HOUR;
  const store = await storeOf(t, onset);
  const refusing = await intakeOf(t, 401, 'Refused. Send the secret made in Sherlog settings as Authorization: Bearer and the secret.');
  const config = await configFile(CONFIG);
  const send = (url, more = [], env = { SHERLOG_INTAKE_SECRET: INTAKE_SECRET }) => run(['--store', store.url, '--config', config, '--at', String(onset),
    '--to-webtrigger', url, ...more], env);

  const refused = await send(refusing.url, ['--issue', 'OPS-7']);
  assert.equal(refused.code, 1);
  assert.equal(refused.stderr, 'push-incident: the alert intake answered 401: Refused. Send the secret made in Sherlog settings as Authorization: Bearer and the secret.\n');
  const unreachable = await send(await closedPort(t));
  assert.match(unreachable.stderr, /^push-incident: could not reach the alert intake at http:\/\/127\.0\.0\.1:\d+ \(.*ECONNREFUSED.*\)\n$/);
  const before = store.seen.length;
  for (const [url, more, env, said] of [
    [refusing.url, [], {}, 'set SHERLOG_INTAKE_SECRET in the environment to the secret made in Sherlog settings (Alert intake)'],
    ['http://intake.example.com/x1/abc', [], undefined, "--to-webtrigger must be the alert intake's https:// address, from Sherlog settings"],
    ['https://user:pw@intake.example.com/x1/abc', [], undefined, "--to-webtrigger must be the alert intake's https:// address"],
    ['not a url', [], undefined, "--to-webtrigger must be the alert intake's https:// address"],
    [refusing.url, ['--out', 'x.json'], undefined, '--to-webtrigger takes --issue KEY, --after --issue KEY, or neither'],
    [refusing.url, ['--project', 'OPS'], undefined, '--to-webtrigger takes --issue KEY, --after --issue KEY, or neither'],
    [refusing.url, ['--project', 'OPS', '--serve', '9095'], undefined, '--to-webtrigger takes'],
    [refusing.url, ['--issue', 'OPS-7', '--summary', 'x'], undefined, '--summary goes with --project, or --to-webtrigger without --issue'],
  ]) {
    const { code, stdout, stderr } = await send(url, more, env);
    assert.equal(code, 1, more.join(' '));
    assert.ok(stderr.startsWith(`push-incident: ${said}`), stderr);
    assert.equal(stdout, '');
  }
  assert.equal(store.seen.length, before, 'refused before the store is read');
  assert.equal(refusing.seen.length, 1);
});

test('inputs are checked before anything is read, each refusal saying what to give', async () => {
  const config = await configFile(CONFIG);
  const store = ['--store', 'http://prometheus:9090'];
  const cases = [
    [[...store, '--config', config, '--issue', 'OPS-7'], {}, 'set JIRA_SITE, JIRA_EMAIL, JIRA_API_TOKEN in the environment'],
    [[...store, '--config', config, '--issue', 'OPS-7'], { ...jiraEnv('http://jira.example.com') }, "JIRA_SITE must be your site's https:// address"],
    [[...store, '--config', config, '--issue', 'ops-7'], jiraEnv('https://example.atlassian.net'), '--issue must be a work item key, such as OPS-123'],
    [[...store, '--preset', 'nagios', '--out', 'x.json'], {}, '--preset must be one of kubernetes, istio, opentelemetry'],
    [[...store, '--config', await configFile({ queries: { latency_ms: 'up' } }), '--out', 'x.json'], {}, 'config: Give a PromQL query for error_rate, cpu_pct, memory_mb.'],
    [[...store, '--config', await configFile({ ...CONFIG, calls: { api: ['db'], cache: [] } }), '--out', 'x.json'], {}, 'config: api calls db, which is not one of the services in calls'],
    [[...store, '--config', config, '--at', '2999-01-01T00:00:00Z', '--out', 'x.json'], {}, '--at is in the future'],
    [['--store', 'http://user:pw@prometheus:9090', '--config', config, '--out', 'x.json'], {}, '--store must be the http:// or https:// base URL'],
    [[...store, '--config', config, '--out', 'x.json', '--issue', 'OPS-7'], {}, 'give one of --out FILE, --issue KEY or --project KEY'],
    [[...store, '--config', config, '--serve', '9095'], {}, '--serve takes --project KEY'],
    [[...store, '--config', config, '--after'], {}, '--after takes --issue KEY, the incident, and no --at, --out, --project or --serve'],
    [[...store, '--config', config, '--after', '--issue', 'OPS-7', '--at', '1764927000'], {}, '--after takes --issue KEY'],
    [[...store, '--config', config, '--issue', 'OPS-7', '--poll', '30'], {}, '--poll goes with --serve, and is how often to ask Jira, in seconds, up to a week (default 120)'],
    [[...store, '--config', config, '--project', 'OPS', '--serve', '9095', '--poll', '0'], {}, '--poll goes with --serve'],
    [[...store, '--config', config, '--project', 'OPS', '--serve', '9095', '--poll', '604801'], {}, '--poll goes with --serve'],
    [[...store, '--config', config, '--issue', 'OPS-7', '--summary', 'x'], {}, '--summary goes with --project'],
  ];

  for (const [args, env, said] of cases) {
    const { code, stdout, stderr } = await run(args, env);
    assert.equal(code, 1, args.join(' '));
    assert.ok(stderr.startsWith(`push-incident: ${said}`), `${args.join(' ')}: ${stderr}`);
    assert.equal(stdout, '');
  }
});
