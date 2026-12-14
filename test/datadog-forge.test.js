// Datadog through the Forge glue, with Forge's storage, queue, resolver, Jira API and fetch replaced by small fakes as in
// index.test.js: its settings kept with its two keys as Forge secrets that never go back to a page, Test connection's
// request to the site's API with Datadog's own headers, every refusal Datadog can answer in the words a person reads, a
// run and a fix check read from it, and its keys taken out with it.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Filter, FilterConditions, Sort, entityStore, mypermissions, queryIn, route, setIn } from './forge-fakes.js';
import { parity } from './store-fakes.js';
import { DATADOG_KEY_WORDS, DATADOG_VERSIONS } from '../src/settings.js';

const store = new Map();
const secrets = new Map();
const pushed = [];
const defs = {};
const fetched = []; // {url, headers} of every request Forge's fetch was asked for
let datadog = async () => ({ ok: true, status: 200, text: async () => '{}' });
let jira = async () => ({ ok: true, status: 200, json: async () => ({}) });
let llm = async () => { throw new Error('no model in tests'); };
let listed = async () => null; // Forge LLMs' list of models

const entities = entityStore(store);
mock.module('@forge/kvs', { namedExports: {
  kvs: { get: async (k) => structuredClone(store.get(k)), set: setIn(store), delete: async (k) => { store.delete(k); }, ...entities,
    getSecret: async (k) => secrets.get(k), setSecret: setIn(secrets), deleteSecret: async (k) => { secrets.delete(k); },
    query: queryIn(store) },
  WhereConditions: { beginsWith: (prefix) => ({ prefix }) }, Filter, FilterConditions, Sort,
} });
mock.module('@forge/llm', { namedExports: { list: () => listed(), chat: (...a) => llm(...a) } });
mock.module('@forge/events', { namedExports: {
  Queue: class { async push(e) { pushed.push(e); } }, InvocationError: class {}, InvocationErrorCode: {},
} });
mock.module('@forge/resolver', { defaultExport: class { define(name, fn) { defs[name] = fn; } getDefinitions() { return defs; } } });
mock.module('@forge/api', {
  defaultExport: {
    // the person asking is a Jira admin, who may edit every work item
    asUser: () => ({ requestJira: (p, o) => mypermissions(p, new Set()) ?? (String(p).includes('mypermissions') ? admin() : jira(p, o)),
      requestTeamworkGraph: async () => ({ ok: true, json: async () => ({ data: {} }) }) }),
    asApp: () => ({ requestJira: (p, o) => jira(p, o) }),
  },
  namedExports: { fetch: async (url, init) => { fetched.push({ url: String(url), headers: init?.headers }); return datadog(String(url)); }, route },
});

const admin = async () => ({ ok: true, status: 200, json: async () => ({ permissions: { ADMINISTER: { havePermission: true } } }) });
const index = await import('../src/index.js');
const { HEADS, entryKey } = await import('../src/record.js');
/** The incident's signed record, entry by entry (src/record.js). */
const entriesOf = (issue) => Array.from({ length: store.get(`${HEADS}/${issue}`)?.seq ?? 0 }, (_, i) => store.get(entryKey(issue, i + 1)));
const call = (name, payload = {}, issue = 'INC-1') => defs[name]({ payload, context: { cloudId: 'c1', extension: { issue: { key: issue } } } });
const ok = (body, status = 200, headers = {}) => ({ ok: status < 400, status, json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)), headers: { get: (name) => headers[name] ?? null } });

const TEAM = parity.stores['team-store'];
const SHOP = { site: 'datadoghq.eu', tag: 'service', queries: Object.fromEntries(Object.entries(TEAM.queries).map(([m, q]) => [m, `${q} by {$service}`])),
  versions: DATADOG_VERSIONS, calls: TEAM.calls };
const KEYS = { datadogApiKey: 'api-key-for-tests', datadogAppKey: 'app-key-for-tests' };
const NAMES = { api: 'datadog-api-key', app: 'datadog-application-key' };
const METRIC_OF = Object.fromEntries(Object.entries(TEAM.queries).map(([metric, query]) => [`${query} by {service}`, metric]));
const NAMES_OF = { latency_ms: 'latency_ms', error_rate: 'error_rate', cpu_pct: 'cpu', memory_mb: 'memory' };

/** Datadog answering the recorded team store's 10 minutes, its readings moved to whichever 10 minutes are asked for;
    those after its end are its first, healthy minute again. */
function teamDatadog(url) {
  const params = new URL(url).searchParams;
  const metric = METRIC_OF[params.get('query')];
  const [from, to] = [Number(params.get('from')), Number(params.get('to'))];
  const shift = to - 30 - TEAM.end;
  const series = Object.entries(TEAM.doc.series).filter(([, m]) => NAMES_OF[metric] in m).map(([service, m]) => {
    const values = m[NAMES_OF[metric]];
    const pointlist = Array.from({ length: (to - from) / 5 + 1 }, (_, i) => {
      const t = from + i * 5;
      const k = Math.min(119, Math.max(0, Math.round((t - shift - (TEAM.end - 595)) / 5)));
      return [t * 1000, shift ? values[k % 12] : values[k]];
    });
    return { metric: 'm', scope: `service:${service}`, tag_set: [`service:${service}`], pointlist };
  });
  return ok({ status: 'ok', res_type: 'time_series', query: params.get('query'), series });
}

beforeEach(() => {
  store.clear(); secrets.clear(); pushed.length = 0; fetched.length = 0;
  datadog = async () => ok({ status: 'ok', series: [] });
  jira = async () => ok({});
  llm = async () => { throw new Error('no model in tests'); };
});

test("Datadog is kept with its site and queries, its keys as Forge secrets; the page is told only that each is kept", async () => {
  secrets.set('source-token', 'a-store-token');
  assert.deepEqual(await call('settings:save', { source: 'datadog', datadog: SHOP, ...KEYS, auto: true }), { saved: true, demo: false });
  const kept = store.get('source');
  assert.deepEqual(kept, { url: 'https://api.datadoghq.eu', auto: true, demo: false, datadog: { ...SHOP, calls: TEAM.calls } });
  assert.deepEqual([secrets.get(NAMES.api), secrets.get(NAMES.app), secrets.has('source-token')], [KEYS.datadogApiKey, KEYS.datadogAppKey, false]);
  const page = await call('settings:get');
  assert.deepEqual([page.source, page.datadog, page.hasDatadogApiKey, page.hasDatadogAppKey, page.url], ['datadog', kept.datadog, true, true, kept.url]);
  assert.doesNotMatch(JSON.stringify(page), /for-tests/, 'never a key');
  assert.deepEqual(await call('source:status'), { connected: true, demo: false, auto: true });
  // saved again with no key typed: the kept ones stay; one typed replaces its own
  assert.deepEqual(await call('settings:save', { source: 'datadog', datadog: SHOP, datadogAppKey: 'a-new-app-key' }), { saved: true, demo: false });
  assert.deepEqual([secrets.get(NAMES.api), secrets.get(NAMES.app)], [KEYS.datadogApiKey, 'a-new-app-key']);
});

test("Datadog with a key neither typed nor kept is not saved, and nothing is kept; a store saved after it takes Datadog's keys out", async () => {
  assert.deepEqual(await call('settings:save', { source: 'datadog', datadog: SHOP, datadogAppKey: 'k' }), { error: DATADOG_KEY_WORDS.datadogApiKey });
  assert.deepEqual(await call('settings:save', { source: 'datadog', datadog: SHOP, datadogApiKey: 'k' }), { error: DATADOG_KEY_WORDS.datadogAppKey });
  assert.deepEqual(await call('settings:save', { source: 'datadog', datadog: { ...SHOP, site: 'datadoghq.co' }, ...KEYS }), {
    error: 'Pick your Datadog site, one of datadoghq.com, us3.datadoghq.com, us5.datadoghq.com, datadoghq.eu, ap1.datadoghq.com, ap2.datadoghq.com, '
      + 'uk1.datadoghq.com, ddog-gov.com, us2.ddog-gov.com: it is in your Datadog address.' });
  assert.equal(store.get('source'), undefined);
  assert.equal(secrets.size, 0);
  await call('settings:save', { source: 'datadog', datadog: SHOP, ...KEYS });
  await call('settings:save', { url: 'https://prom.example.com', config: { queries: TEAM.queries }, token: 't0k' });
  assert.deepEqual([...secrets.keys()], ['source-token']);
  assert.equal((await call('settings:get')).source, undefined);
});

test("Test connection asks the site's API with Datadog's headers, the keys typed first, and says what each query found", async () => {
  secrets.set(NAMES.api, 'kept-api');
  secrets.set(NAMES.app, 'kept-app');
  datadog = async (url) => teamDatadog(url);
  const found = await call('settings:test', { source: 'datadog', datadog: SHOP, datadogApiKey: 'typed-api' });
  assert.equal(fetched.length, 4);
  for (const { url, headers } of fetched) {
    assert.match(url, /^https:\/\/api\.datadoghq\.eu\/api\/v1\/query\?from=\d+&to=\d+&query=/);
    assert.deepEqual(headers, { Accept: 'application/json', 'DD-API-KEY': 'typed-api', 'DD-APPLICATION-KEY': 'kept-app' });
  }
  const to = Number(new URL(fetched[0].url).searchParams.get('to'));
  assert.ok(Math.abs(to - (Date.now() / 1000 - 60 + 30)) < 5, 'the 10 minutes that ended a minute ago');
  assert.equal(found.services.length, Object.keys(TEAM.doc.series).length);
  assert.deepEqual(found.found.memory_mb, Object.keys(TEAM.doc.series).sort());
  assert.equal(typeof found.alarm, 'boolean');
  assert.deepEqual(await call('settings:test', { source: 'datadog', datadog: SHOP }), { services: found.services, alarm: found.alarm,
    abnormal: found.abnormal, found: found.found });
  secrets.clear();
  assert.deepEqual(await call('settings:test', { source: 'datadog', datadog: SHOP }), { error: DATADOG_KEY_WORDS.datadogApiKey });
});

const KEYS_WORDS = 'check the API key and the application key in Sherlog settings, that both are from this Datadog site, and that the '
  + 'application key may query timeseries (timeseries_query)';

test("each refusal Datadog can answer is said in words a person can act on, and the keys never are", async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const said = async (answer) => {
    datadog = answer;
    return (await call('settings:test', { source: 'datadog', datadog: SHOP, ...KEYS })).error;
  };
  assert.equal(await said(async () => ok({ errors: ['Unauthorized'] }, 401)), `Datadog answered 401: ${KEYS_WORDS}.`);
  assert.equal(await said(async () => ok({ errors: ['Forbidden'] }, 403)), `Datadog answered 403: ${KEYS_WORDS}.`);
  assert.equal(await said(async () => ok({ errors: ['Too many requests'] }, 429, { 'X-RateLimit-Reset': '37' })),
    'Datadog answered 429: its rate limit for metric queries is used up, and resets in 37 s.');
  assert.equal(await said(async () => ok('slow down', 429, { 'X-RateLimit-Reset': 'soon' })),
    'Datadog answered 429: its rate limit for metric queries is used up for now, so try again in a few minutes.');
  for (const reset of ['x37', '37x']) {
    assert.equal(await said(async () => ok('', 429, { 'X-RateLimit-Reset': reset })),
      'Datadog answered 429: its rate limit for metric queries is used up for now, so try again in a few minutes.');
  }
  for (const headers of [undefined, {}]) {
    assert.equal(await said(async () => ({ ...ok('', 429), headers })),
      'Datadog answered 429: its rate limit for metric queries is used up for now, so try again in a few minutes.');
  }
  assert.equal(await said(async () => ok('', 500)), 'Datadog answered 500: Datadog could not answer just now, so try again in a minute.');
  assert.equal(await said(async () => ok('', 503)), 'Datadog answered 503: Datadog could not answer just now, so try again in a minute.');
  assert.equal(await said(async () => ok({ errors: ['Error parsing query:', 'unknown function'] }, 400)),
    'Datadog answered 400: Error parsing query:; unknown function.');
  assert.equal(await said(async () => ok(`bad ${'q'.repeat(300)}`, 400)), `Datadog answered 400: bad ${'q'.repeat(196)}.`);
  assert.equal(await said(async () => ok('  not a query  \n', 400)), 'Datadog answered 400: not a query.');
  assert.equal(await said(async () => ok({ errors: [] }, 400)), 'Datadog answered 400: {"errors":[]}.');
  assert.equal(await said(async () => ok('Not found', 404)), 'Datadog answered 404.');
  assert.equal(await said(async () => ok('<html>', 200)), 'Datadog did not answer with JSON: check the Datadog site in Sherlog settings.');
  assert.equal(await said(async () => ok('x'.repeat(5_000_001))), "Datadog's answer is too large for one 10-minute window: narrow the queries' {*} in Sherlog settings, such as {env:prod}.");
  assert.equal(await said(async () => { throw new Error('getaddrinfo ENOTFOUND'); }),
    "Sherlog could not reach Datadog's API. A Jira admin saves the Datadog site in Sherlog settings and approves the connection Atlassian asks about.");
  assert.deepEqual(logged.mock.calls.at(-1).arguments, ['sherlog datadog fetch failed', 'getaddrinfo ENOTFOUND']);
  assert.equal(await said(async () => ok({ status: 'error', error: 'Rule error' })), "Datadog's answer to the latency_ms query is not a successful one: Rule error");
});

test("a store's run asks the store with its token, never with Datadog's headers", async (t) => {
  t.mock.method(console, 'error', () => {});
  store.set('source', { url: 'https://prom.example.com', config: { queries: TEAM.queries }, auto: true, demo: false });
  secrets.set('source-token', 't0k');
  secrets.set(NAMES.api, 'stale-api');
  await call('start', { kind: 'monitoring' });
  await index.runJob(pushed[0]);
  assert.deepEqual(fetched[0].headers, { Accept: 'application/json', Authorization: 'Bearer t0k' });
});

test('"Find who calls whom" says Datadog is not read for calls; they are typed in its settings', async () => {
  assert.deepEqual(await call('settings:graph', { source: 'datadog', datadog: SHOP, ...KEYS }),
    { why: 'Sherlog does not read a call graph from Datadog: type which service calls which in its settings.' });
  assert.deepEqual(fetched, []);
});

const toolCall = (name, args) => ({ id: `t${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });

test('a run from Datadog reads its four queries with its keys, names the root cause and the version deployed, and says so in the comment', async (t) => {
  t.mock.method(Date, 'now', () => (TEAM.end + 600) * 1000); // its points are in: no wait
  store.set('source', { url: 'https://api.datadoghq.eu', auto: true, demo: false, datadog: SHOP });
  secrets.set(NAMES.api, 'kept-api');
  secrets.set(NAMES.app, 'kept-app');
  datadog = async (url) => {
    const { searchParams } = new URL(url);
    if (!searchParams.get('query').includes('version')) return teamDatadog(url);
    const from = Number(searchParams.get('from'));
    const served = (version, start) => ({ tag_set: ['service:email', `version:${version}`],
      pointlist: Array.from({ length: (TEAM.end - start) / 20 }, (_, i) => [(start + i * 20) * 1000, 4]) });
    return ok({ status: 'ok', series: [served('1.4.0', from), served('1.5.0', from + 3600 - 300)] });
  };
  const script = [[toolCall('get_metric', { service: 'email', metric: 'error_rate' })],
    [toolCall('submit_ranking', { causes: [{ service: 'email', fault_type: 'errors', reason: 'r', confidence: 0.9, evidence: ['c1'] }], ticket_note: 'n', customer_update: 'u' })]];
  llm = async () => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: script.shift() } }] });
  // the list of models cannot be read: the run goes on with the pinned ones, and the log says why
  const warned = t.mock.method(console, 'warn', () => {});
  listed = async () => { throw Object.assign(new Error('list unavailable'), { status: 503 }); };
  t.after(() => { listed = async () => null; });
  const comments = [];
  jira = async (path, opts = {}) => {
    const p = String(path);
    if (p.endsWith('/comment')) comments.push(JSON.parse(opts.body));
    if (p.includes('fields=summary,project')) return ok({ fields: { summary: 'Emails failing', project: { key: 'OPS' } } });
    if (p.includes('createmeta')) return ok({ issueTypes: [{ id: '2', name: 'Task' }] });
    if (p.endsWith('/rest/api/3/issue') && opts.method === 'POST') return ok({ key: 'OPS-3' }, 201);
    return ok({}, 201);
  };
  assert.equal((await call('start', { kind: 'monitoring', end: TEAM.end })).phase, 'queued');
  await index.runJob(pushed[0]);
  const run = store.get('run:INC-1');
  assert.equal(run.phase, 'done', run.error);
  assert.equal(run.verdict.answer, 'email');
  assert.deepEqual([run.verdict.route, warned.mock.calls[0].arguments.slice(0, 3)], [['claude-haiku-5-5'], ['sherlog could not list the models', 503, 'list unavailable']]);
  assert.equal(run.deploy.version, '1.5.0');
  assert.equal(fetched.length, 5);
  assert.ok(fetched.every(({ url, headers }) => url.startsWith('https://api.datadoghq.eu/api/v1/query?') && headers['DD-API-KEY'] === 'kept-api'));
  assert.match(JSON.stringify(comments[0]), /email started serving version 1\.5\.0 at \d\d:\d\d UTC, 5 minutes before the outage began \(Datadog APM's version tag\): roll back that deploy\./);
  // the rollback request names that version, and the incident's signed record keeps it
  assert.equal((await call('rollback')).key, 'OPS-3');
  const requested = entriesOf('INC-1').find((e) => e.type === 'rollback-requested');
  assert.deepEqual(requested.data.deploy, { replicaset: null, namespace: null, at: run.deploy.at, kind: 'datadog', version: '1.5.0' });
});

test("a run Datadog refuses fails with Datadog's words, which the panel shows; a key not kept is sent as none", async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(Date, 'now', () => (TEAM.end + 600) * 1000);
  store.set('source', { url: 'https://api.datadoghq.eu', auto: true, demo: false, datadog: SHOP });
  secrets.set(NAMES.api, 'kept-api');
  datadog = async () => ok({ errors: ['Forbidden'] }, 403);
  await call('start', { kind: 'monitoring', end: TEAM.end });
  await index.runJob(pushed[0]);
  assert.deepEqual([store.get('run:INC-1').phase, store.get('run:INC-1').error], ['failed', `Datadog answered 403: ${KEYS_WORDS}.`]);
  assert.deepEqual(fetched[0].headers, { Accept: 'application/json', 'DD-API-KEY': 'kept-api', 'DD-APPLICATION-KEY': '' });
});

test("the fix check reads Datadog again with its keys: the 10 minutes that ended a minute ago against the incident's", async (t) => {
  store.set('source', { url: 'https://api.datadoghq.eu', auto: true, demo: false, datadog: SHOP });
  secrets.set(NAMES.api, 'kept-api');
  secrets.set(NAMES.app, 'kept-app');
  store.set('run:INC-4', { phase: 'done', kind: 'monitoring', end: TEAM.end, updatedAt: 1, requestId: 'R', rollbackKey: 'INC-5',
    verdict: { answer: 'email', causes: [{ service: 'email', confidence: 0.9, verified: true }] } });
  datadog = async (url) => teamDatadog(url);
  jira = async () => ok({}, 201);
  t.mock.method(Date, 'now', () => (TEAM.end + 1800) * 1000);
  const reply = await call('verifyFix', {}, 'INC-4');
  assert.equal(reply.fixCheck.method, 'monitoring');
  assert.equal(reply.fixCheck.cleared, true, JSON.stringify(reply.fixCheck.stillAbnormal));
  assert.deepEqual(fetched.map(({ url }) => new URL(url).searchParams.get('to')),
    [...Array(4).fill(String(TEAM.end + 30)), ...Array(4).fill(String(TEAM.end + 1800 - 60 + 30))]);
  assert.ok(fetched.every(({ headers }) => headers['DD-APPLICATION-KEY'] === 'kept-app'));
  // the record says which 10 minutes were read after the rollback: those that ended a minute before the check
  assert.deepEqual(entriesOf('INC-4').find((e) => e.type === 'fix-check').data.read, { incidentEnd: TEAM.end, afterEnd: TEAM.end + 1800 - 60 });
});
