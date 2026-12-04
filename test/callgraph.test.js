// The call graph found by itself (src/callgraph.js): read from the store's own service-graph metrics when the admin
// gave no `calls`, at run time and from the settings page's "Find who calls whom", against fake store answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SOURCES, callsOver, edgesOf, findGraph, foundSummary, graphLine, graphMissing, withGraph } from '../src/callgraph.js';
import { CALLS, checkCalls, readDoc } from '../src/engine/incident.js';
import { toAdf, toText } from '../src/report.js';
import { runStore, storeGraph } from '../src/run.js';
import { DEMO, QUERIES, SHOP_EDGES, answering, answersFrom, clock, recorded, storeGet, vector } from './store-fakes.js';

const [OTEL, ISTIO] = SOURCES;
const URL_ = 'https://prom.example.com';
const END = DEMO.end;
/** A store with only instant queries: `answers` maps a metric name to its answer, or to a function that throws. */
const instantStore = (answers, asked = []) => storeGet(null, (query) => {
  const metric = Object.keys(answers).find((m) => query.includes(m));
  return typeof answers[metric] === 'function' ? answers[metric]() : answers[metric] ?? vector([]);
}, asked);

test('the queries ask each metric for its calls over the last hour, by the labels its docs give', () => {
  assert.equal(OTEL.query, 'sum by (client, server) (increase(traces_service_graph_request_total[1h])) > 0');
  assert.deepEqual([OTEL.caller, OTEL.callee], ['client', 'server']);
  assert.equal(ISTIO.query, 'sum by (source_workload, destination_workload) (increase(istio_requests_total{source_workload!="unknown",destination_workload!="unknown"}[1h])) > 0');
  assert.deepEqual([ISTIO.caller, ISTIO.callee], ['source_workload', 'destination_workload']);
});

test('calls are read from a vector by the caller and callee labels, renamed as the metric queries are', () => {
  const result = vector([[{ client: 'web', server: 'api' }, 3], [{ client: 'api', server: 'api' }, 9], [{ client: 'api-v2', server: 'db' }, 1],
    [{ server: 'db' }, 4], [{ client: 'constructor', server: 'db' }, 4]]).data.result;
  assert.deepEqual(edgesOf(result, OTEL, { 'api-v2': 'api' }), [['web', 'api'], ['api', 'db'], ['constructor', 'db']]);
  assert.deepEqual(edgesOf([null, {}], OTEL), []); // not a series: nothing, never a throw
});

test('the graph is kept over the services the store has metrics for, each call once', () => {
  const edges = [['user', 'web'], ['web', 'api'], ['web', 'api'], ['api', 'db'], ['api', 'postgres'], ['db', 'api']];
  const calls = callsOver(edges, ['web', 'api', 'db', 'idle']);
  assert.deepEqual(calls, { web: ['api'], api: ['db'], db: ['api'], idle: [] }); // no user, no postgres; a loop is a graph
  checkCalls(calls);
});

test('the service-graph metric is asked first, in one instant query at the end of the 10 minutes', async () => {
  const asked = [];
  const found = await findGraph(URL_, Object.keys(CALLS), END, instantStore({ traces_service_graph: vector(SHOP_EDGES) }, asked));
  assert.deepEqual(found, { calls: CALLS, metric: 'traces_service_graph_request_total', edges: 13, services: 11 });
  assert.deepEqual(asked, [{ query: OTEL.query, time: END }]);
});

test("a store without it is asked for Istio's requests, and one that cannot answer a query is skipped", async (t) => {
  t.mock.method(console, 'log', () => {});
  const istio = vector([[{ source_workload: 'web', destination_workload: 'api' }, 5], [{ source_workload: 'api', destination_workload: 'db' }, 5]]);
  const asked = [];
  const found = await findGraph(URL_, ['web', 'api', 'db'], END, instantStore({ istio_requests_total: istio }, asked));
  assert.deepEqual(found, { calls: { web: ['api'], api: ['db'], db: [] }, metric: 'istio_requests_total', edges: 2, services: 3 });
  assert.deepEqual(asked.map((a) => a.query), [OTEL.query, ISTIO.query]);
  const refusing = instantStore({ traces_service_graph: () => { throw new Error('422'); }, istio_requests_total: istio });
  assert.equal((await findGraph(URL_, ['web', 'api', 'db'], END, refusing)).metric, 'istio_requests_total');
  const matrix = async () => ({ status: 'success', data: { resultType: 'matrix', result: [] } }); // not an instant answer
  assert.equal(await findGraph(URL_, ['web', 'api'], END, matrix), null);
});

test('no service-graph metrics is null; names that match no service say which names the metric has', async () => {
  assert.equal(await findGraph(URL_, ['web', 'api'], END, instantStore({})), null);
  const theirs = vector([[{ client: 'webservice', server: 'apiservice' }, 2], [{ client: 'apiservice', server: 'postgres' }, 2]]);
  const unmatched = await findGraph(URL_, ['web', 'api'], END, instantStore({ traces_service_graph: theirs }));
  assert.deepEqual(unmatched, { calls: null, metric: 'traces_service_graph_request_total', edges: 2, names: ['apiservice', 'postgres', 'webservice'] });
  assert.equal(graphMissing(unmatched, ['web', 'api']), 'traces_service_graph_request_total has 2 calls, but none between two of the services your '
    + 'queries return (web, api). Its names are, for example, apiservice, postgres, webservice: map them to yours in "rename", then try again.');
  assert.match(graphMissing(null, ['web', 'api']), /^No service-graph metrics in this store: Sherlog looked for traces_service_graph_request_total and istio_requests_total/);
  // a store's own names are shown cut short, and only when they are plain names
  const long = vector([[{ client: 'w'.repeat(200), server: 'apiservice' }, 2], [{ client: '[click](https://x.example)', server: 'apiservice' }, 2]]);
  assert.deepEqual((await findGraph(URL_, ['web', 'api'], END, instantStore({ traces_service_graph: long }))).names, ['apiservice', 'w'.repeat(60)]);
  assert.match(graphMissing({ metric: 'istio_requests_total', edges: 1, names: [] }, ['web', 'api']), /has 1 call, but none .*\(web, api\)\. Map its names to yours in "rename"/);
  // with the names mapped in settings, the same answer is a graph
  const mapped = await findGraph(URL_, ['web', 'api'], END, instantStore({ traces_service_graph: theirs }), { webservice: 'web', apiservice: 'api' });
  assert.deepEqual(mapped.calls, { web: ['api'], api: [] });
});

test('services that cannot be a call graph are refused, as the run itself refuses them', async () => {
  const edges = vector([[{ client: 'Web', server: 'api' }, 1]]);
  await assert.rejects(findGraph(URL_, ['Web', 'api'], END, instantStore({ traces_service_graph: edges })), /"Web" is not a valid service name/);
});

test("a found graph is put on the document; one that is the shop's own leaves the document as it was", () => {
  const shop = { format: 'sherlog-incident/1', series: {} };
  assert.equal(withGraph(shop, Object.fromEntries(Object.entries(CALLS).reverse().map(([s, c]) => [s, [...c].reverse()]))), shop);
  const other = { ...CALLS, frontend: ['catalog'] };
  assert.deepEqual(withGraph(shop, other), { ...shop, calls: other });
  const team = { format: 'sherlog-incident/1', calls: { api: [], db: [] }, series: {} };
  assert.deepEqual(withGraph(team, { api: ['db'], db: [] }).calls, { api: ['db'], db: [] });
  assert.deepEqual(withGraph(team, { constructor: [], db: [] }).calls, { constructor: [], db: [] }); // a name is only a name
});

test('a run says its graph was found, from which metric and how large; a graph that was given says nothing', () => {
  const graph = foundSummary({ calls: CALLS, metric: 'traces_service_graph_request_total', edges: 13, services: 11 });
  assert.deepEqual(graph, { source: 'found', metric: 'traces_service_graph_request_total', edges: 13, services: 11 });
  assert.equal(graphLine(graph), "Call graph found by itself from the store's service-graph metrics (traces_service_graph_request_total): "
    + '13 calls between 11 services. None was written in settings.');
  assert.match(graphLine({ ...graph, edges: 1, services: 2 }), /: 1 call between 2 services\./);
  assert.equal(graphLine(undefined), null);
  assert.equal(graphLine({ source: 'given' }), null);
});

// --- at run time ----------------------------------------------------------------------------------------------

const flat = (v) => Array(120).fill(v);
// an API in front of a database whose memory grows; neither is one of the shop's services
const SMALL = { series: { api: { latency_ms: flat(20), error_rate: flat(0), cpu_pct: flat(250), memory_mb: flat(300) },
  db: { cpu_pct: flat(40), memory_mb: [...Array(80).fill(100), ...Array(40).fill(105)] } } };
const TRACED = vector([[{ client: 'user', server: 'api' }, 9], [{ client: 'api', server: 'db' }, 9], [{ client: 'api', server: 'redis' }, 9]]);

test("a team's store with no calls in settings is investigated on the graph its own service-graph metrics hold", async () => {
  const store = { url: URL_, config: { queries: QUERIES } };
  const asked = [];
  const requests = [];
  const get = storeGet(answersFrom(SMALL, END), (query) => (query.includes('traces_service_graph') ? TRACED : vector([])), asked);
  const chat = answering('db', 'memory', { also: [['get_dependencies', { service: 'api' }]], requests });
  const final = await runStore(store, END, chat, get, null, async () => {}, clock());
  assert.equal(final.verdict.answer, 'db');
  assert.deepEqual(final.graph, { source: 'found', metric: 'traces_service_graph_request_total', edges: 1, services: 2 });
  assert.equal(asked[0].query, OTEL.query);
  assert.equal(asked[0].time, END);
  assert.match(JSON.stringify(requests[1].messages), /calls \(downstream\): db/); // the agent's tools read the found graph
  assert.equal(JSON.stringify(final).includes('redis'), false); // the graph itself is not kept on the run
  assert.ok(JSON.stringify(toAdf(final)).includes(graphLine(final.graph)));
  assert.ok(toText(final).includes(graphLine(final.graph)));
});

test('calls written in settings are used as given, and the store is not asked for a graph', async () => {
  const store = { url: URL_, config: { queries: QUERIES, calls: { api: [], db: ['api'] } } };
  const asked = [];
  const requests = [];
  const get = storeGet(answersFrom(SMALL, END), (query) => (query.includes('traces_service_graph') ? TRACED : vector([])), asked);
  const final = await runStore(store, END, answering('db', 'memory', { also: [['get_dependencies', { service: 'db' }]], requests }), get, null, async () => {}, clock());
  assert.equal(final.graph, undefined);
  assert.equal(asked.some((a) => a.query.includes('service_graph') || a.query.includes('istio')), false);
  assert.match(JSON.stringify(requests[1].messages), /calls \(downstream\): api/);
});

test('a store with no service-graph metrics, or one that fails, is investigated with no graph, as before', async (t) => {
  t.mock.method(console, 'log', () => {});
  const store = { url: URL_, config: { queries: QUERIES } };
  const none = await runStore(store, END, answering('db', 'memory'), storeGet(answersFrom(SMALL, END), () => vector([])), null, async () => {}, clock());
  assert.equal(none.verdict.answer, 'db');
  assert.equal(none.graph, undefined);
  const failing = storeGet(answersFrom(SMALL, END), () => { throw new Error('the store answered 500'); });
  const failed = await runStore(store, END, answering('db', 'memory'), failing, null, async () => {}, clock());
  assert.equal(failed.verdict.answer, 'db');
  assert.equal(failed.graph, undefined);
  // names the graph cannot hold never stop the graph search from being best effort: the run's own check then speaks
  const strange = { series: { Api: SMALL.series.api, db: SMALL.series.db } };
  const get = storeGet(answersFrom(strange, END), () => TRACED);
  await assert.rejects(runStore(store, END, answering('db', 'memory'), get, null, async () => {}, clock()), /The telemetry was refused: "Api" is not a valid service name/);
});

test("the demo store's graph is found in its service-graph metric, and the shop is investigated as it always was", async () => {
  const store = { url: 'https://sherlog-jade.vercel.app/demo/prometheus', demo: true };
  const requests = [];
  const get = storeGet(recorded(DEMO), (query) => (query.includes('traces_service_graph') ? vector(SHOP_EDGES) : vector([])));
  const final = await runStore(store, END, answering('email', 'error_rate', { requests }), get, async () => ({ root: 'email', fault: 'errors' }), async () => {}, clock());
  assert.deepEqual(final.graph, { source: 'found', metric: 'traces_service_graph_request_total', edges: 13, services: 11 });
  assert.equal(final.truth.aiRight, true);
  assert.match(requests[0].messages[0].content, /an online shop built from 11 microservices/);
  // a shop whose calls differ from the built-in ones is investigated on what was found
  const other = vector(SHOP_EDGES.filter(([labels]) => labels.server !== 'email'));
  const requestsOther = [];
  const differs = await runStore(store, END, answering('email', 'error_rate', { requests: requestsOther }), storeGet(recorded(DEMO), () => other),
    async () => ({ root: 'email', fault: 'errors' }), async () => {}, clock());
  assert.equal(differs.graph.edges, 12);
  assert.match(requestsOther[0].messages[0].content, /a system built from 11 services/);
});

// --- from the settings page -----------------------------------------------------------------------------------

test('"Find who calls whom" reads the services the queries return, then the graph between them, whatever calls are typed', async () => {
  const typed = { url: URL_, config: { queries: QUERIES, calls: { api: [], db: [], gone: [] }, rename: { 'api-v2': 'api' } } };
  const traced = vector([[{ client: 'api-v2', server: 'db' }, 9]]);
  const { services, found } = await storeGraph(typed, END, storeGet(answersFrom(SMALL, END), (query) => (query.includes('traces_service_graph') ? traced : vector([]))));
  assert.deepEqual(services, ['api', 'db']);
  assert.deepEqual(found, { calls: { api: ['db'], db: [] }, metric: 'traces_service_graph_request_total', edges: 1, services: 2 });
  readDoc({ format: 'sherlog-incident/1', tick_seconds: 5, calls: found.calls, metrics: ['m'], series: { api: { m: flat(1) }, db: { m: flat(1) } } });
});
