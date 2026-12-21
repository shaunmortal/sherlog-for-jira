// Reading Datadog (src/datadog.js), with its answers in the shape Datadog's API documents (GET /api/v1/query): what is
// asked of it, that the same numbers make the same document as a Prometheus-compatible store's (and as the engine of
// record's, on the recorded team store), how its 10-15 s points fill the 5 s ticks and when they are refused, the
// answers refused and in which words, the caps, the time budget, the deploy from the version tag, and a whole run, Test
// connection and fix check read from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DATADOG_GAPS, LAG_SECONDS, READ_BUDGET_MS, datadogUrl, deployOfDatadog, queryOf, readDatadog, readDatadogSeries, settled,
  versionStarted } from '../src/datadog.js';
import { fetchDocument } from '../src/engine/prometheus.js';
import { readDoc } from '../src/engine/incident.js';
import { LOOK_BACK_MINUTES, beganAt, changeToUndo, deployLine, deployedWhen } from '../src/deploys.js';
import { onsetLine } from '../src/onset.js';
import { checkDatadog, readStore, runStore, verifyStoreFix } from '../src/run.js';
import { DATADOG_QUERIES, DATADOG_VERSIONS } from '../src/settings.js';
import { SherlogError } from '../src/sherlog.js';
import { parity, recorded } from './store-fakes.js';

const TEAM = parity.stores['team-store']; // a team's store recorded with the engine of record's document for it
const METRIC_OF = Object.fromEntries(Object.entries(TEAM.queries).map(([metric, query]) => [`${query} by {service}`, metric]));
const DD = { site: 'datadoghq.com', tag: 'service', queries: Object.fromEntries(Object.entries(TEAM.queries).map(([m, q]) => [m, `${q} by {$service}`])),
  calls: TEAM.calls };

/** A series as Datadog's API answers one (MetricsQueryMetadata), its points [ms, value or null]. */
const ddSeries = (tags, pointlist, query = 'q') => ({ aggr: 'avg', display_name: 'm', expression: query, interval: 5, length: pointlist.length,
  metric: 'm', pointlist, scope: tags.join(','), start: pointlist[0]?.[0] ?? 0, end: pointlist.at(-1)?.[0] ?? 0, tag_set: tags, unit: [null, null] });
/** A successful answer (MetricsQueryResponse) holding these series. */
const ddAnswer = (series, query = 'q') => ({ status: 'ok', res_type: 'time_series', resp_version: 1, query, message: '', group_by: ['service'],
  from_date: 0, to_date: 0, series, times: [], values: [] });
/** A store's recorded query_range answer in Datadog's shape: each series' samples as points, its service as its tag. */
const fromStore = (answer, query) => ddAnswer(answer.data.result.map((r) => ddSeries([`service:${r.metric.service}`],
  r.values.map(([t, v]) => [Number(t) * 1000, Number.isFinite(Number(v)) ? Number(v) : null]), query)), query);

/** Datadog answering the recorded team store, each query in Datadog's shape; `asked` keeps every URL. */
function teamDatadog(asked = [], versions = null) {
  return async (url) => {
    asked.push(url);
    const query = new URL(url).searchParams.get('query');
    if (query.includes('version')) return versions ?? ddAnswer([]);
    return fromStore(await recorded(TEAM)(`https://prom.example/api/v1/query_range?query=${encodeURIComponent(TEAM.queries[METRIC_OF[query]])}`), query);
  };
}
const clock = (start = 0) => {
  let t = start;
  const slept = [];
  return { now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; }, slept };
};

// --- what is asked of Datadog --------------------------------------------------------------------------------------

test("a query goes to the site's API, from and to in whole seconds, the query encoded", () => {
  const url = datadogUrl('datadoghq.eu', 'avg:trace.http.request{env:prod} by {service} * 1000', 1700000000.4, 1700000600.2);
  assert.equal(new URL(url).origin + new URL(url).pathname, 'https://api.datadoghq.eu/api/v1/query');
  assert.deepEqual(Object.fromEntries(new URL(url).searchParams), { from: '1700000000', to: '1700000601',
    query: 'avg:trace.http.request{env:prod} by {service} * 1000' });
  assert.ok(!url.includes(' '));
});

test('$service is replaced by the service tag wherever it is', () => {
  assert.equal(queryOf(DATADOG_VERSIONS, 'app'), 'sum:trace.http.request.hits{*} by {app,version}.as_count()');
  assert.equal(queryOf('a{$service:x} by {$service}', 'svc'), 'a{svc:x} by {svc}');
  assert.equal(queryOf(DATADOG_QUERIES.error_rate, 'service'),
    'default_zero(sum:trace.http.request.errors{*} by {service}.as_count()) / sum:trace.http.request.hits{*} by {service}.as_count()');
});

test('four queries are made, one per metric in order, each from 30 s before the 10 minutes to 30 s after them', async () => {
  const asked = [];
  await readDatadog(DD, TEAM.end, teamDatadog(asked));
  assert.deepEqual(asked.map((url) => Object.fromEntries(new URL(url).searchParams)), Object.values(TEAM.queries).map((q) => ({
    from: String(TEAM.end - 630), to: String(TEAM.end + 30), query: `${q} by {service}` })));
});

// --- the same numbers make the same document -------------------------------------------------------------------------

test("the same numbers read from Datadog make the same document as from a store: the engine of record's, on the recorded team store", async () => {
  const fromDatadog = await readDatadog(DD, TEAM.end, teamDatadog());
  assert.deepEqual(fromDatadog, TEAM.doc);
  assert.deepEqual(fromDatadog, await fetchDocument({ url: 'https://prom.example', queries: TEAM.queries, calls: TEAM.calls }, TEAM.end, recorded(TEAM)));
  // catalog has no data: left out, its callers calling what it called; db has no latency or errors: read without them
  assert.ok(!('catalog' in fromDatadog.series));
  assert.deepEqual(Object.keys(fromDatadog.series.db), ['cpu', 'memory']);
});

test('without a call graph, as from a store: each service found, calling nothing', async () => {
  const { calls, ...noGraph } = DD;
  const fromDatadog = await readDatadog(noGraph, TEAM.end, teamDatadog());
  assert.ok(calls);
  assert.deepEqual(fromDatadog, await fetchDocument({ url: 'https://prom.example', queries: TEAM.queries }, TEAM.end, recorded(TEAM)));
  assert.deepEqual(fromDatadog.calls.email, []);
});

// --- Datadog's points on the engine's 5 s ticks ----------------------------------------------------------------------

const END = 1_700_000_000; // tick 119; tick 0 is END - 595
const at = (k) => END - (119 - k) * 5;
const QUERIES = { latency_ms: 'lat by {$service}', error_rate: 'err by {$service}', cpu_pct: 'cpu by {$service}', memory_mb: 'mem by {$service}' };
const ONE = { site: 'datadoghq.com', tag: 'service', queries: QUERIES };
/** Datadog answering `latency` (series by query) for latency and the same steady CPU of api and db for the rest. */
const answering = (latency, others = null) => async (url) => {
  const query = new URL(url).searchParams.get('query');
  if (query.startsWith('lat')) return latency;
  const steady = (s) => ddSeries([`service:${s}`], Array.from({ length: 134 }, (_, i) => [(END - 630 + i * 5) * 1000, 40]));
  return others ?? ddAnswer(query.startsWith('cpu') ? [steady('api'), steady('db')] : []);
};
/** api's latency, `value(t)` at each point `every` seconds over the window read, as Datadog sends them. */
const pointsEvery = (every, value, { from = END - 630, to = END + 30 } = {}) => Array.from({ length: Math.floor((to - from) / every) + 1 },
  (_, i) => [(from + i * every) * 1000, value(from + i * every)]);
const latencyOf = async (pointlist) => (await readDatadog(ONE, END, answering(ddAnswer([ddSeries(['service:api'], pointlist)])))).series.api.latency_ms;

test('points 15 s apart (the Agent\'s checks) fill the ticks between with a straight line; one on a tick is read as it is', async () => {
  const ramp = (t) => (t - (END - 630)) / 15; // 0, 1, 2, ... at each point
  const ticks = await latencyOf(pointsEvery(15, ramp));
  assert.equal(ticks.length, 120);
  ticks.forEach((v, k) => assert.ok(Math.abs(v - ramp(at(k))) < 1e-9, `tick ${k}`));
});

test("a null in Datadog's 5 s buckets is no point: the points either side fill it", async () => {
  const halves = pointsEvery(5, (t) => ((t / 5) % 2 ? null : 100 + (t % 100)));
  const ticks = await latencyOf(halves);
  assert.ok(ticks.every(Number.isFinite));
  const real = halves.filter(([, v]) => v !== null).map(([t, v]) => [t / 1000, v]);
  const [before, after] = [real.findLast(([t]) => t <= at(60)), real.find(([t]) => t >= at(60))];
  const line = before[0] === after[0] ? before[1] : before[1] + ((after[1] - before[1]) * (at(60) - before[0])) / (after[0] - before[0]);
  assert.equal(ticks[60], line);
});

test('one missing point (30 s between two) is filled; two missing (45 s) are refused, by name and time, never invented', async () => {
  const missing = (n) => pointsEvery(15, () => 7).filter(([t]) => !(t / 1000 > at(50) && t / 1000 <= at(50) + 15 * n));
  assert.deepEqual(await latencyOf(missing(1)), Array(120).fill(7));
  await assert.rejects(latencyOf(missing(2)), (err) => {
    assert.match(err.message, /^api latency_ms has no samples from \d\d:\d\d:\d\d UTC to \d\d:\d\d:\d\d UTC \(45 s\); /);
    assert.ok(err.message.endsWith(DATADOG_GAPS.advice));
    return true;
  });
});

test('the newest point may stand for the last ticks up to 15 s after it; a series that stops earlier is refused', async () => {
  assert.deepEqual(await latencyOf(pointsEvery(5, () => 3, { to: END - 15 })), Array(120).fill(3));
  await assert.rejects(latencyOf(pointsEvery(5, () => 3, { to: END - 20 })), /api latency_ms has no samples from .* \(20 s\)/);
  await assert.rejects(latencyOf(pointsEvery(5, () => 3, { from: at(0) + 20 })), /\(20 s\)/);
});

test("points out of order, or with a value Datadog sent as null or not a number, are sorted and skipped", async () => {
  const points = pointsEvery(10, () => 9);
  const ticks = await latencyOf([...points.reverse(), [END * 1000, null], [END * 1000, 'x'], ['t', 1], [1], null]);
  assert.deepEqual(ticks, Array(120).fill(9));
});

// --- answers that are refused, and series that are no service's -------------------------------------------------------

test("Datadog's own example answer, a series over every host with no service tag, is no service's: no data", async () => {
  const example = { query: 'avg:system.cpu.idle{*}', res_type: 'time_series', status: 'ok',
    series: [{ aggr: 'avg', display_name: 'system.cpu.idle', expression: 'avg:system.cpu.idle{*}', metric: 'system.cpu.idle',
      pointlist: [[1681683300000.0, 77.62145685254418]], scope: '*' }] };
  await assert.rejects(readDatadog(ONE, END, answering(example, example)), /^Error: no data: none of the queries returned a series/);
});

test('a group with no service, as Datadog names it, and a service outside the call graph are left out, not refused', async () => {
  const steady = (tags) => ddSeries(tags, pointsEvery(10, () => 5));
  // and what is not a series as Datadog documents one: null, tags that are no list, a tag that is no string, no points
  const odd = [null, { ...steady([]), tag_set: 'service:api' }, steady([7, 'service:typed']), { tag_set: ['service:silent'] }];
  const answer = ddAnswer([steady(['service:api']), steady(['service:N/A']), steady(['service:']), steady(['env:prod']), steady(['service:other']), ...odd]);
  const doc = await readDatadog({ ...ONE, calls: { api: ['db'], db: [] } }, END, answering(answer));
  assert.deepEqual(Object.keys(doc.series), ['api', 'db']);
  const { found } = await readDatadogSeries(ONE, END, answering(answer));
  assert.deepEqual(found, { latency_ms: ['api', 'other', 'typed'], error_rate: [], cpu_pct: ['api', 'db'], memory_mb: [] });
  const inGraph = await readDatadogSeries({ ...ONE, calls: { api: ['db'], db: [] } }, END, answering(answer));
  assert.deepEqual(inGraph.found.latency_ms, ['api']);
});

test('two series for one service are refused: the query must group by the service tag alone', async () => {
  const twice = ddAnswer([ddSeries(['service:api', 'host:a'], pointsEvery(10, () => 1)), ddSeries(['service:api', 'host:b'], pointsEvery(10, () => 2))]);
  await assert.rejects(readDatadog(ONE, END, answering(twice)), { message: 'two series for api latency_ms: group the query by {$service} alone' });
});

test("an answer that is not a successful one is refused, with Datadog's own words when it gives them", async () => {
  await assert.rejects(readDatadog(ONE, END, answering({ status: 'error', error: 'Rule error: unknown metric' })),
    { message: "Datadog's answer to the latency_ms query is not a successful one: Rule error: unknown metric" });
  await assert.rejects(readDatadog(ONE, END, answering({ status: 'ok' })), { message: "Datadog's answer to the latency_ms query is not a successful one" });
  await assert.rejects(readDatadog(ONE, END, answering({ status: 'error', error: 'e'.repeat(250) })),
    { message: `Datadog's answer to the latency_ms query is not a successful one: ${'e'.repeat(200)}` });
  await assert.rejects(readDatadog(ONE, END, answering(null)), /not a successful one$/);
});

test('80 services are read; more are refused before the engine reads them, with how to narrow the queries', async () => {
  const eighty = ddAnswer(Array.from({ length: 80 }, (_, i) => ddSeries([`service:s${i}`], pointsEvery(10, () => 1))));
  assert.equal(Object.keys((await readDatadog(ONE, END, answering(eighty, ddAnswer([])))).series).length, 80);
  const many = ddAnswer(Array.from({ length: 81 }, (_, i) => ddSeries([`service:s${i}`], pointsEvery(10, () => 1))));
  await assert.rejects(readDatadog(ONE, END, answering(many, ddAnswer([]))), { message: "Datadog returned 81 services and Sherlog reads at most 80: "
    + 'narrow the queries\' {*} to your system, such as {env:prod}, or list its services in "which service calls which"' });
});

test('a call graph that would be refused is refused before Datadog is asked anything', async () => {
  const asked = [];
  await assert.rejects(readDatadog({ ...ONE, calls: { api: ['api'], db: [] } }, END, async (url) => { asked.push(url); }), { message: 'api calls itself' });
  assert.deepEqual(asked, []);
});

test('a Datadog slower than the budget is given up on, saying how far it got', async () => {
  let t = 0;
  const slow = { now: () => t };
  const get = async () => { t += READ_BUDGET_MS / 2 + 1; return ddAnswer([]); };
  await assert.rejects(readDatadogSeries(ONE, END, get, { clock: slow }), { message: 'Datadog took over 2 minutes for the first 2 of 4 queries, so it was given up on' });
  t = 0;
  let first = true;
  const justInTime = async () => { if (first) t += READ_BUDGET_MS; first = false; return ddAnswer([]); };
  assert.deepEqual((await readDatadogSeries(ONE, END, justInTime, { clock: slow })).found.memory_mb, [], 'exactly the budget is not over it');
});

test("a run waits for Datadog's newest points: until a minute after the 10 minutes end, and never longer", async () => {
  const fresh = clock(END * 1000);
  await settled(END, fresh);
  assert.deepEqual(fresh.slept, [LAG_SECONDS * 1000]);
  const halfway = clock((END + 20) * 1000);
  await settled(END, halfway);
  assert.deepEqual(halfway.slept, [40_000]);
  const later = clock((END + LAG_SECONDS) * 1000);
  await settled(END, later);
  const early = clock(0); // a clock far behind the end still waits a minute at most
  await settled(END, early);
  assert.deepEqual([later.slept, early.slept], [[], [LAG_SECONDS * 1000]]);
});

// --- the deploy: a version first seen just before the outage ----------------------------------------------------------

const BEGAN = END - 120;
const SINCE = BEGAN - LOOK_BACK_MINUTES * 60;

test('a version first seen in the half hour before the outage started then; the newest such one is named', () => {
  const firsts = new Map([['v1', SINCE - 600], ['v2', BEGAN - 1200], ['v3', BEGAN - 360]]);
  assert.deepEqual(versionStarted(firsts, BEGAN), { at: BEGAN - 360, version: 'v3' });
  assert.deepEqual(versionStarted(new Map([['v1', SINCE - 1], ['v2', SINCE]]), BEGAN), { at: SINCE, version: 'v2' });
  assert.deepEqual(versionStarted(new Map([['v1', SINCE - 1], ['v2', BEGAN + 60]]), BEGAN), { at: BEGAN + 60, version: 'v2' }); // the slack after
});

test('no version new in the look-back is said; no request before it, or no version at all, says nothing', () => {
  assert.deepEqual(versionStarted(new Map([['v1', SINCE - 1], ['v2', BEGAN + 61], ['v0', SINCE - 3000]]), BEGAN), { at: null });
  assert.equal(versionStarted(new Map([['v2', BEGAN - 60]]), BEGAN), null, 'a quiet service: its version only looks new');
  assert.equal(versionStarted(new Map(), BEGAN), null);
  assert.deepEqual(versionStarted(new Map([['v1', SINCE - 1], ['<b>new</b>', BEGAN - 60]]), BEGAN), { at: BEGAN - 60, version: null });
  assert.deepEqual(versionStarted(new Map([['v1', SINCE - 1], ['v2 beta', BEGAN - 60]]), BEGAN), { at: BEGAN - 60, version: null });
  assert.equal(versionStarted(new Map([['v2', SINCE]]), BEGAN), null, 'first seen as the look-back starts: nothing served before it');
});

test("requests with no version tag (Datadog's N/A group) are no version: they neither name a deploy nor show that none was new", () => {
  // every request untagged, all along: Datadog cannot say
  assert.equal(versionStarted(new Map([['N/A', SINCE - 600]]), BEGAN), null);
  // a build that dropped the tag began serving in the look-back: something started, and Datadog cannot name it
  assert.equal(versionStarted(new Map([['2.4.1', SINCE - 600], ['N/A', BEGAN - 300]]), BEGAN), null);
  // a tagged version that started in the look-back is still named, whether untagged requests began after it or before
  assert.deepEqual(versionStarted(new Map([['2.4.1', SINCE - 600], ['n/a', BEGAN - 300], ['2.4.0', BEGAN - 900]]), BEGAN), { at: BEGAN - 900, version: '2.4.0' });
  assert.deepEqual(versionStarted(new Map([['v1', SINCE - 600], ['N/A', BEGAN - 900], ['v2', BEGAN - 300]]), BEGAN), { at: BEGAN - 300, version: 'v2' });
  assert.deepEqual(versionStarted(new Map([['v1', SINCE - 600], ['N/A', SINCE - 900]]), BEGAN), { at: null });
});

/** The versions answer: each [service, version, first second it served] with requests every 20 s from then to `to`. */
const versionsAnswer = (rows, to = END) => ddAnswer(rows.map(([service, version, from]) => ddSeries([`service:${service}`, `version:${version}`],
  [[(from - 20) * 1000, 0], ...pointsEvery(20, () => 12, { from, to })])));

test("the deploy is read from the versions query over the hour before the outage, for the service named only", async () => {
  const asked = [];
  const get = async (url) => {
    asked.push(Object.fromEntries(new URL(url).searchParams));
    return versionsAnswer([['email', 'v41', BEGAN - 3600], ['email', 'v42', BEGAN - 420], ['cart', 'v9', BEGAN - 60], ['email', 'v42', BEGAN - 300]]);
  };
  const dd = { ...ONE, versions: DATADOG_VERSIONS };
  assert.deepEqual(await deployOfDatadog(dd, 'email', BEGAN, END, get), { kind: 'datadog', service: 'email', began: BEGAN, at: BEGAN - 420, version: 'v42' });
  assert.deepEqual(asked, [{ from: String(BEGAN - 3600), to: String(END), query: 'sum:trace.http.request.hits{*} by {service,version}.as_count()' }]);
  assert.deepEqual(await deployOfDatadog(dd, 'cart', BEGAN, END, get), null, 'cart served nothing before its version: Datadog cannot say');
  assert.deepEqual(await deployOfDatadog(dd, 'payment', BEGAN, END, get), null);
});

test('with no versions query nothing is asked; a failed read names no deploy, says why in the log and never fails the run', async (t) => {
  const logged = t.mock.method(console, 'log', () => {});
  const asked = [];
  assert.equal(await deployOfDatadog(ONE, 'email', BEGAN, END, async (url) => { asked.push(url); }), null);
  assert.deepEqual([asked, logged.mock.callCount()], [[], 0]);
  const dd = { ...ONE, versions: DATADOG_VERSIONS };
  assert.equal(await deployOfDatadog(dd, 'email', BEGAN, END, async () => { throw new Error('Datadog answered 403.'); }), null);
  assert.equal(await deployOfDatadog(dd, 'email', BEGAN, END, async () => ({ status: 'error' })), null);
  assert.equal(await deployOfDatadog(dd, 'email', BEGAN, END, async () => { throw undefined; }), null);
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments), [
    ['sherlog Datadog versions not read, so no deploy is named', 'Datadog answered 403.'],
    ['sherlog Datadog versions not read, so no deploy is named', "Datadog's answer to the versions query is not a successful one"],
    ['sherlog Datadog versions not read, so no deploy is named', undefined]]);
});

test('a version is first seen at its first request in any of its series; a series of no requests, or with no version, is none', async () => {
  const served = (tags, points) => ddSeries(tags, points);
  const answer = ddAnswer([
    null,
    served(['service:email', 'version:v1'], pointsEvery(20, () => 3, { from: BEGAN - 3600, to: END })),
    served(['service:email', 'version:v2', 'host:a'], pointsEvery(20, () => 0, { from: BEGAN - 1500, to: END })), // no request yet
    served(['service:email', 'version:v2', 'host:b'], pointsEvery(20, () => 2, { from: BEGAN - 600, to: END })),
    served(['service:email'], pointsEvery(20, () => 9, { from: BEGAN - 120, to: END })), // no version tag
  ]);
  assert.deepEqual(await deployOfDatadog({ ...ONE, versions: DATADOG_VERSIONS }, 'email', BEGAN, END, async () => answer),
    { kind: 'datadog', service: 'email', began: BEGAN, at: BEGAN - 600, version: 'v2' });
});

test("the deploy line says the version, when it first served and that it is Datadog's version tag; or that none was new", () => {
  const deploy = { kind: 'datadog', service: 'email', began: BEGAN, at: BEGAN - 420, version: 'v42' };
  assert.equal(deployLine({ deploy, verdict: { answer: 'email' } }),
    "email started serving version v42 at 22:04 UTC, 7 minutes before the outage began (Datadog APM's version tag): roll back that deploy.");
  assert.equal(deployLine({ deploy: { ...deploy, version: null }, verdict: { answer: 'cart' } }),
    "email started serving a new version at 22:04 UTC, 7 minutes before the outage began (Datadog APM's version tag).");
  assert.equal(deployedWhen({ deploy }, 'email'), '7 minutes before the outage began');
  assert.equal(changeToUndo({ deploy, verdict: { answer: 'email' } }), 'version v42 of email, first serving requests at 22:04 UTC');
  assert.equal(changeToUndo({ deploy: { ...deploy, version: null }, verdict: { answer: 'email' } }), 'the new version of email, first serving requests at 22:04 UTC');
  assert.equal(deployLine({ deploy: { kind: 'datadog', service: 'email', began: BEGAN, at: null } }),
    'No new version of email started in the 30 minutes before the outage began: every version tag Datadog APM saw on its requests then '
    + 'had served requests before (a return to a version that served in the half hour before would not show).');
});

// --- a run, Test connection and the fix check, read from Datadog ------------------------------------------------------

const STORE = { url: 'https://api.datadoghq.com', demo: false, auto: true, datadog: { ...DD, versions: DATADOG_VERSIONS } };
const toolCall = (name, args) => ({ id: `t${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });

test("a new incident's run from Datadog waits for its points, starts at the creation time, reads no store, and names the version deployed", async () => {
  const asked = [];
  const began = beganAt(readDoc(TEAM.doc).alarm, TEAM.end);
  const get = teamDatadog(asked, versionsAnswer([['email', 'v7', began - 3600], ['email', 'v8', began - 240]], TEAM.end));
  const script = [[toolCall('get_metric', { service: 'email', metric: 'error_rate' })],
    [toolCall('submit_ranking', { causes: [{ service: 'email', fault_type: 'errors', reason: 'r', confidence: 0.9, evidence: ['c1'] }], ticket_note: 'n', customer_update: 'u' })]];
  const chat = async () => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: script.shift() } }] });
  const c = clock(TEAM.end * 1000);
  const final = await runStore(STORE, TEAM.end, chat, get, null, async () => {}, c, true);
  assert.equal(c.slept[0], LAG_SECONDS * 1000);
  assert.deepEqual(final.onset, { source: 'created', at: TEAM.end, guard: 0, why: 'datadog' });
  assert.match(onsetLine(final.onset), /^Datadog's monitors are not read, so Sherlog read the 10 minutes before the incident was created/);
  assert.equal(final.verdict.answer, 'email');
  assert.equal(final.graph, undefined, 'no call graph looked for: the one in settings is read');
  assert.deepEqual(final.deploy, { kind: 'datadog', service: 'email', began, at: began - 240, version: 'v8' });
  assert.ok(asked.every((url) => url.startsWith('https://api.datadoghq.com/api/v1/query?')), 'no alerts API, no service graph');
  assert.equal(asked.length, 5);
});

test("a store's run reads at once: only Datadog's waits for its points", async () => {
  const script = [[toolCall('submit_ranking', { causes: [{ service: 'email', fault_type: 'errors', reason: 'r', confidence: 0.4, evidence: [] }], ticket_note: 'n', customer_update: 'u' })]];
  const chat = async () => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: script.shift() ?? [] } }] });
  const c = clock(TEAM.end * 1000);
  let sleptBefore = null; // how many waits came before the store was first asked
  const get = async (url) => {
    sleptBefore ??= c.slept.length;
    return recorded(TEAM)(url);
  };
  await runStore({ url: 'https://prom.example', config: { queries: TEAM.queries, calls: TEAM.calls } }, TEAM.end, chat, get, null, async () => {}, c)
    .catch(() => {});
  assert.equal(sleptBefore, 0);
});

test('read through readStore, a failed Datadog read says what went wrong', async () => {
  await assert.rejects(readStore(STORE, TEAM.end, async () => ({ status: 'error' })), (err) => err instanceof SherlogError
    && err.message === "Reading your monitoring failed: Datadog's answer to the latency_ms query is not a successful one");
});

test('Test connection reads the 10 minutes that ended a minute ago: the services each query found, and the alarm', async () => {
  const asked = [];
  const checked = await checkDatadog(STORE, TEAM.end + LAG_SECONDS, teamDatadog(asked));
  assert.equal(new URL(asked[0]).searchParams.get('to'), String(TEAM.end + 30));
  assert.equal(checked.alarm, true);
  assert.deepEqual(checked.services, Object.keys(TEAM.doc.series));
  const reporting = (metric) => Object.keys(TEAM.doc.series).filter((s) => metric in TEAM.doc.series[s]).sort();
  assert.deepEqual(checked.found, { latency_ms: reporting('latency_ms'), error_rate: reporting('error_rate'), cpu_pct: reporting('cpu'),
    memory_mb: reporting('memory') });
  // what a run could not read is said beside what each query found
  const stopped = await checkDatadog({ datadog: ONE }, END + LAG_SECONDS, answering(ddAnswer([ddSeries(['service:api'], pointsEvery(60, () => 1))])));
  assert.match(stopped.error, /^api latency_ms has no samples from .* \(60 s\); Sherlog fills at most one missing Datadog point/);
  assert.deepEqual(stopped.found, { latency_ms: ['api'], error_rate: [], cpu_pct: ['api', 'db'], memory_mb: [] });
});

test("the fix check reads Datadog's last 10 minutes as of a minute ago, against the incident's own", async () => {
  const asked = [];
  const get = teamDatadog(asked);
  // the 10 minutes after the rollback: the incident's own again, 10 minutes later, so the outage has not stopped
  const later = async (url) => {
    const answer = await get(url);
    return { ...answer, series: answer.series.map((s) => ({ ...s, pointlist: s.pointlist.map(([t, v]) => [t + 600_000, v]) })) };
  };
  const found = await verifyStoreFix(STORE, TEAM.end, TEAM.end + 600 + LAG_SECONDS, get, 0, null, 'email', later);
  assert.deepEqual(asked.map((url) => new URL(url).searchParams.get('to')), [...Array(4).fill(String(TEAM.end + 30)), ...Array(4).fill(String(TEAM.end + 630))]);
  assert.equal(found.cleared, false);
  assert.equal(found.method, 'monitoring');
});
