// Reading a team's Prometheus-compatible store, one promise at a time: what is asked of the store, every answer
// that is refused and in which words, how samples become the 120 readings (one missing reading filled, never two),
// which names and limits a team's metrics get, and what becomes of the call graph when the store lacks a service.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchDocument, queryUrl } from '../src/engine/prometheus.js';
import { SERVICES } from '../src/engine/incident.js';

const END = 1_700_000_000; // 22:13:20 UTC; the window's 120 ticks run from 22:03:25 to 22:13:20
const QUERIES = { latency_ms: 'q_latency', error_rate: 'q_errors', cpu_pct: 'q_cpu', memory_mb: 'q_memory' };
const METRIC_OF = { q_latency: 'latency_ms', q_errors: 'error_rate', q_cpu: 'cpu_pct', q_memory: 'memory_mb' };

/** The unix time of tick k (0 to 119). */
const at = (k) => END - (119 - k) * 5;
/** One sample on each of the 120 ticks, as a store sends them: [time, "value"]. */
const samples = (valueAt) => Array.from({ length: 120 }, (_, k) => [at(k), String(valueAt(k))]);
const flat = (value) => samples(() => value);
const steady = (value) => Array(120).fill(value);
const without = (values, ...ticks) => values.filter(([t]) => !ticks.map(at).includes(t));
const of = (service, values, label = 'service') => ({ metric: { [label]: service }, values });
const matrix = (...result) => ({ status: 'success', data: { resultType: 'matrix', result } });

/** A store that answers each metric's query with the matrix given for it (no series for the others), and records
    every URL it was asked for. */
function store(answers) {
  const asked = [];
  const get = async (url) => {
    asked.push(url);
    return answers[METRIC_OF[new URL(url).searchParams.get('query')]] ?? matrix();
  };
  return { get, asked };
}
const TEAM = { url: 'https://prom.example', queries: QUERIES, calls: { api: ['db'], db: [] } };
/** The document read from a store with these answers, for a team whose api calls its db (unless `over` says else). */
const read = (answers, over = {}) => fetchDocument({ ...TEAM, ...over }, END, store(answers).get);
/** A store where api and db both report latency; api's samples as given. */
const withApiLatency = (values) => ({ latency_ms: matrix(of('api', values), of('db', flat(5))) });

// --- what is asked of the store -------------------------------------------------------------------------------

test("a query goes to the store's query_range API, its times to the millisecond, in steps of 5 s", () => {
  assert.equal(queryUrl('https://prom.example', 'up', 1700000000.1234, 1700000600.5),
    'https://prom.example/api/v1/query_range?query=up&start=1700000000.123&end=1700000600.500&step=5s');
});

test('the PromQL is encoded for a URL', () => {
  const url = queryUrl('https://prom.example', 'sum by (service) (rate(errors[1m]))', 0, 600);

  assert.equal(new URL(url).searchParams.get('query'), 'sum by (service) (rate(errors[1m]))');
  assert.ok(!url.includes(' '));
});

test('four queries are made, one per metric in order, each from 5 s before the 10 minutes to 5 s after them', async () => {
  const { get, asked } = store(withApiLatency(flat(20)));

  await fetchDocument(TEAM, END, get);

  const ranges = asked.map((url) => new URL(url).searchParams).map((p) => [p.get('query'), p.get('start'), p.get('end')]);
  assert.deepEqual(ranges, [
    ['q_latency', '1699999395.000', '1700000005.000'], ['q_errors', '1699999395.000', '1700000005.000'],
    ['q_cpu', '1699999395.000', '1700000005.000'], ['q_memory', '1699999395.000', '1700000005.000'],
  ]);
});

test('a call graph that would be refused is refused before the store is asked anything', async () => {
  const { get, asked } = store(withApiLatency(flat(20)));

  await assert.rejects(fetchDocument({ ...TEAM, calls: { api: ['api'], db: [] } }, END, get), { message: 'api calls itself' });
  assert.equal(asked.length, 0);
});

// --- answers that are refused ---------------------------------------------------------------------------------

const NOT_A_MATRIX = 'expected a successful query_range answer with resultType "matrix"';

test('an answer whose status is not success is refused', async () => {
  await assert.rejects(read({ latency_ms: { status: 'error', data: { resultType: 'matrix', result: [] } } }), { message: NOT_A_MATRIX });
});

test('an answer that is a vector, not a matrix, is refused', async () => {
  await assert.rejects(read({ latency_ms: { status: 'success', data: { resultType: 'vector', result: [] } } }), { message: NOT_A_MATRIX });
});

test('a success that carries no data is refused the same way', async () => {
  await assert.rejects(read({ latency_ms: { status: 'success' } }), { message: NOT_A_MATRIX });
});

test('no answer at all is refused the same way, not crashed on', async () => {
  await assert.rejects(fetchDocument(TEAM, END, async () => undefined), { message: NOT_A_MATRIX });
});

test('a series with no service label is refused, with the aggregation that would give it one', async () => {
  await assert.rejects(read({ latency_ms: matrix({ metric: { job: 'api' }, values: flat(20) }) }),
    { message: 'a series has no "service" label: aggregate by it, e.g. sum by (service) (...)' });
});

test('a series for a service outside the call graph is refused, naming the service and the label it came from', async () => {
  await assert.rejects(read({ latency_ms: matrix(of('api', flat(20)), of('cache', flat(1))) }),
    { message: 'a series has service "cache" (label "service"), not one of the services in your call graph; add it or leave it out of the query' });
});

test('two series for the same service and metric are refused, with the aggregation that would merge them', async () => {
  await assert.rejects(read({ latency_ms: matrix(of('api', flat(20)), of('api', flat(30))) }),
    { message: 'two series for api latency_ms: aggregate them in the query, e.g. avg by (service) (...)' });
});

test('a matrix that carries no result list simply holds no series', async () => {
  const doc = await read({ ...withApiLatency(flat(20)), cpu_pct: { status: 'success', data: { resultType: 'matrix' } } });

  assert.deepEqual(doc.metrics, ['latency_ms']);
});

test('a store with no series at all for these 10 minutes is refused', async () => {
  await assert.rejects(read({}), { message: 'no data: none of the queries returned a series for these 10 minutes' });
});

// --- labels ---------------------------------------------------------------------------------------------------

test('the label that names the service can be another one', async () => {
  const doc = await read({ latency_ms: matrix(of('api', flat(20), 'app'), of('db', flat(5), 'app')) }, { service_label: 'app' });

  assert.deepEqual(Object.keys(doc.series), ['api', 'db']);
});

test('a series lacking that other label is refused in its name', async () => {
  await assert.rejects(read({ latency_ms: matrix(of('api', flat(20))) }, { service_label: 'app' }),
    { message: 'a series has no "app" label: aggregate by it, e.g. sum by (app) (...)' });
});

test("rename maps the store's name for a service onto the call graph's", async () => {
  const doc = await read({ latency_ms: matrix(of('api-prod', flat(20)), of('db', flat(5))) }, { rename: { 'api-prod': 'api' } });

  assert.deepEqual(doc.series.api.latency_ms, steady(20));
});

// --- samples into readings ------------------------------------------------------------------------------------

test('the 120 readings are the samples on the 120 ticks that end at the incident, oldest first', async () => {
  const beyond = [[at(0) - 5, '999'], ...samples((k) => k + 1), [END + 5, '999']];

  const doc = await read(withApiLatency(beyond));

  assert.deepEqual(doc.series.api.latency_ms, Array.from({ length: 120 }, (_, k) => k + 1));
});

test('a sample taken exactly on a tick is its reading, however far away the next sample is', async () => {
  const doc = await read(withApiLatency([...flat(20), [END + 60, '999']]));

  assert.equal(doc.series.api.latency_ms[119], 20);
});

test('samples that arrive out of time order are read in time order', async () => {
  const doc = await read(withApiLatency(samples((k) => k + 1).reverse()));

  assert.deepEqual(doc.series.api.latency_ms.slice(0, 3), [1, 2, 3]);
});

test('of two samples for the same instant, the larger is the one read, as the engine of record sorts them', async () => {
  const doubled = [...flat(20), [at(50), '80'], [at(50), '40']];

  const doc = await read(withApiLatency(doubled));

  assert.equal(doc.series.api.latency_ms[50], 80);
});

test('one missing reading is filled with a straight line between its neighbours', async () => {
  const doc = await read(withApiLatency(without(samples((k) => (k < 50 ? 10 : 20)), 50)));

  assert.deepEqual(doc.series.api.latency_ms.slice(49, 52), [10, 15, 20]);
});

test('a reading between two samples off the ticks lies on the line between them, nearer the nearer one', async () => {
  const offTicks = [...without(flat(10), 50, 51), [at(50) - 2, '10'], [at(50) + 6, '26']];

  const doc = await read(withApiLatency(offTicks));

  assert.deepEqual(doc.series.api.latency_ms.slice(50, 52), [14, 24]);
});

test('a NaN sample is dropped, and the gap it leaves is filled like any other', async () => {
  const idle = samples((k) => (k === 50 ? 'NaN' : k < 50 ? 10 : 20));

  const doc = await read(withApiLatency(idle));

  assert.equal(doc.series.api.latency_ms[50], 15);
});

test('two missing readings in a row are refused, saying from when to when and how to query instead', async () => {
  await assert.rejects(read(withApiLatency(without(flat(20), 50, 51))),
    { message: 'api latency_ms has no samples from 22:07:30 UTC to 22:07:45 UTC (15 s); only one missing reading is filled, so query with step=5s' });
});

test('a series that starts one tick late holds its first sample back over that tick', async () => {
  const doc = await read(withApiLatency(without(samples((k) => k + 1), 0)));

  assert.deepEqual(doc.series.api.latency_ms.slice(0, 2), [2, 2]);
});

test('a series that starts two ticks late is refused: nothing is invented at the edge', async () => {
  await assert.rejects(read(withApiLatency(without(flat(20), 0, 1))),
    { message: 'api latency_ms has no samples from 22:03:25 UTC to 22:03:35 UTC (10 s); only one missing reading is filled, so query with step=5s' });
});

test('a series that ends one tick early holds its last sample over the last tick', async () => {
  const doc = await read(withApiLatency(without(samples((k) => k + 1), 119)));

  assert.deepEqual(doc.series.api.latency_ms.slice(118), [119, 119]);
});

test('a series that ends two ticks early is refused', async () => {
  await assert.rejects(read(withApiLatency(without(flat(20), 118, 119))),
    { message: 'api latency_ms has no samples from 22:13:10 UTC to 22:13:20 UTC (10 s); only one missing reading is filled, so query with step=5s' });
});

// --- which metrics, under which names and limits --------------------------------------------------------------

const ALL_FOUR = (api) => ({
  latency_ms: matrix(of('api', flat(api.latency_ms ?? 20)), of('db', flat(5))),
  error_rate: matrix(of('api', flat(api.error_rate ?? 0.01)), of('db', flat(0))),
  cpu_pct: matrix(of('api', flat(api.cpu_pct ?? 30)), of('db', flat(40))),
  memory_mb: matrix(of('api', flat(api.memory_mb ?? 200)), of('db', flat(900))),
});

test('the document says its format, its tick length and that it brings no logs', async () => {
  const doc = await read(withApiLatency(flat(20)));

  assert.deepEqual([doc.format, doc.tick_seconds, doc.logs], ['sherlog-incident/1', 5, []]);
});

test("a team's store keeps latency_ms and error_rate by name, and its CPU and memory become cpu and memory", async () => {
  const doc = await read(ALL_FOUR({}));

  assert.deepEqual(doc.metrics, ['latency_ms', 'error_rate', 'cpu', 'memory']);
  assert.deepEqual(Object.keys(doc.series.api), ['latency_ms', 'error_rate', 'cpu', 'memory']);
});

test("a team's CPU is not capped at 100: it is summed over instances and cores", async () => {
  const doc = await read(ALL_FOUR({ cpu_pct: 250 }));

  assert.deepEqual(doc.series.api.cpu, steady(250));
});

test("a team's memory, on a scale of its own, is not raised to 1", async () => {
  const doc = await read(ALL_FOUR({ memory_mb: 0.5 }));

  assert.deepEqual(doc.series.api.memory, steady(0.5));
});

test("a team's latency of zero is raised to the 0.1 ms the format allows", async () => {
  const doc = await read(ALL_FOUR({ latency_ms: 0 }));

  assert.deepEqual(doc.series.api.latency_ms, steady(0.1));
});

test("a team's error rate above 1 is held at 1", async () => {
  const doc = await read(ALL_FOUR({ error_rate: 1.2 }));

  assert.deepEqual(doc.series.api.error_rate, steady(1));
});

test("a team's error rate below 0 is held at 0", async () => {
  const doc = await read(ALL_FOUR({ error_rate: -0.1 }));

  assert.deepEqual(doc.series.api.error_rate, steady(0));
});

test("the simulator's store keeps the shop's names, so its CPU is capped at 100 and its memory raised to 1", async () => {
  const doc = await read(ALL_FOUR({ cpu_pct: 250, memory_mb: 0.5 }), { simulated: true });

  assert.deepEqual([doc.series.api.cpu_pct, doc.series.api.memory_mb], [steady(100), steady(1)]);
});

test("the simulator's store with all four metrics on every service lists no metrics: the shop's four are understood", async () => {
  const doc = await read(ALL_FOUR({}), { simulated: true });

  assert.equal('metrics' in doc, false);
});

test("the simulator's store with a metric missing on one service lists the metrics, and leaves that one out for that service", async () => {
  const answers = { ...ALL_FOUR({}), latency_ms: matrix(of('api', flat(20))) };

  const doc = await read(answers, { simulated: true });

  assert.deepEqual(doc.metrics, ['latency_ms', 'error_rate', 'cpu_pct', 'memory_mb']);
  assert.deepEqual(Object.keys(doc.series.db), ['error_rate', 'cpu_pct', 'memory_mb']);
});

test('a metric that no service reports is left out of the list', async () => {
  const doc = await read({ latency_ms: matrix(of('api', flat(20))), cpu_pct: matrix(of('db', flat(40))) });

  assert.deepEqual(doc.metrics, ['latency_ms', 'cpu']);
});

test('a service is kept when the store has even one metric for it: a database has no HTTP latency', async () => {
  const doc = await read({ latency_ms: matrix(of('api', flat(20))), cpu_pct: matrix(of('db', flat(40))) });

  assert.deepEqual(doc.series.db, { cpu: steady(40) });
});

test('a series of nothing but NaN is a metric the service does not report', async () => {
  const doc = await read({ latency_ms: matrix(of('api', flat(20)), of('db', flat('NaN'))), cpu_pct: matrix(of('db', flat(40))) });

  assert.deepEqual(Object.keys(doc.series.db), ['cpu']);
});

test('a series with no values at all is a metric the service does not report', async () => {
  const doc = await read({ latency_ms: matrix(of('api', flat(20)), { metric: { service: 'db' } }), cpu_pct: matrix(of('db', flat(40))) });

  assert.deepEqual(Object.keys(doc.series.db), ['cpu']);
});

// --- the call graph -------------------------------------------------------------------------------------------

const latencyFor = (...services) => ({ latency_ms: matrix(...services.map((s) => of(s, flat(20)))) });
const NO_GRAPH = { calls: undefined };

test("with no call graph, a store holding exactly the shop's eleven services is the shop: the document brings no calls", async () => {
  const doc = await read(latencyFor(...SERVICES), NO_GRAPH);

  assert.equal('calls' in doc, false);
});

test('with no call graph, every service the store holds is taken, in name order, calling nothing', async () => {
  const doc = await read(latencyFor('zeta', 'api'), NO_GRAPH);

  assert.deepEqual(Object.entries(doc.calls), [['api', []], ['zeta', []]]);
});

test("eleven services that are not all the shop's are their own system, not the shop", async () => {
  const doc = await read(latencyFor('cache', 's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10'), NO_GRAPH);

  assert.equal(Object.keys(doc.calls).length, 11);
});

test("the shop's eleven services and one more are their own system, not the shop", async () => {
  const doc = await read(latencyFor(...SERVICES, 'search'), NO_GRAPH);

  assert.equal(Object.keys(doc.calls).length, 12);
});

test('a service of the call graph the store has nothing for is left out of the calls and the series', async () => {
  const doc = await read(latencyFor('api', 'db'), { calls: { api: ['db', 'cache'], db: [], cache: [] } });

  assert.deepEqual(doc.calls, { api: ['db'], db: [] });
  assert.deepEqual(Object.keys(doc.series), ['api', 'db']);
});

test('the caller of a left-out service calls what it called instead, so a chain through it still holds', async () => {
  const doc = await read(latencyFor('api', 'db'), { calls: { api: ['queue'], queue: ['db'], db: [] } });

  assert.deepEqual(doc.calls, { api: ['db'], db: [] });
});

test('a callee reached both directly and through a left-out service is listed once', async () => {
  const doc = await read(latencyFor('api', 'db'), { calls: { api: ['db', 'queue'], queue: ['db'], db: [] } });

  assert.deepEqual(doc.calls.api, ['db']);
});

test('a left-out service that calls its own caller back does not make the caller call itself', async () => {
  const doc = await read(latencyFor('api', 'db'), { calls: { api: ['queue'], queue: ['api', 'db'], db: [] } });

  assert.deepEqual(doc.calls.api, ['db']);
});

test('two left-out services that call each other are each walked once, and what lies past them is still reached', async () => {
  const doc = await read(latencyFor('api', 'db'), { calls: { api: ['queue'], queue: ['worker'], worker: ['queue', 'db'], db: [] } });

  assert.deepEqual(doc.calls.api, ['db']);
});
