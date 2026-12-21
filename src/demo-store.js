// Sherlog's demo store, bundled in the app: four hours of the engine's own demo outages (demoprom.py), written by
// scripts/import-demo-store.py into src/samples/demo-outages.js. A demo incident is read, told its truth and has its
// fix checked here, inside Atlassian, as the engine's demo store answers them, with no request to any host.
// Each hour has an outage (they take TURNS), always in progress at the moment asked about: its last tick at
// `at`. As a team's store does, it answers query_range for its four metrics and two instant queries: who calls whom
// (a service-graph metric) and when each service's ReplicaSets were created (kube-state-metrics).
import DATA from './samples/demo-outages.js';
import { CALLS, METRICS, SERVICES, TICK_SECONDS, WINDOW_TICKS } from './engine/incident.js';
import { DEMO_QUERIES, verifyStoreFix } from './run.js';
import { DEMO_URL } from './settings.js';

const HOUR_SECONDS = 3600;
const LAST = WINDOW_TICKS - 1;

// Which bundled outage each hour serves, counted from 00:00 UTC: never the last hour's, and each reaches other services
const TURNS = [0, 1, 0, 1, 2, 3];

const outageAt = (at) => DATA.outages[TURNS[Math.floor(at / HOUR_SECONDS) % TURNS.length]];

/** What the demo broke for the outage at `at`: shown after an investigation, never to the agent. */
export function demoTruth(at) {
  const { root, fault } = outageAt(at);
  return { root, fault };
}

/** The outage's readings, or with `rolledBack` its replay: rolling back the root ends its fault, while any other
    service had nothing of its own to remove, so the outage goes on as it was. */
function readingsOf(outage, rolledBack) {
  if (rolledBack !== outage.root) return outage.series;
  return Object.fromEntries(Object.entries(outage.series).map(([s, metrics]) => [s, { ...metrics, ...outage.rolled_back[s] }]));
}

const matrix = (result) => ({ status: 'success', data: { resultType: 'matrix', result } });
const vector = (at, samples) => ({ status: 'success', data: { resultType: 'vector',
  result: samples.map(([metric, value]) => ({ metric, value: [at, String(value)] })) } });

/** A query_range answer from `start` to `end`, the last tick at `at`, earlier ticks every TICK_SECONDS before it.
    An unknown query matches nothing, as an unknown metric name does in Prometheus. */
function queryRange(params, readings, at) {
  const metric = METRICS.find((m) => DEMO_QUERIES[m] === (params.get('query') ?? '').trim());
  const start = Number(params.get('start'));
  const end = Number(params.get('end'));
  if (!metric || !(end >= start)) return matrix([]);
  const first = at - Math.round((at - start) / TICK_SECONDS) * TICK_SECONDS;
  const stamps = Array.from({ length: Math.floor((end - first) / TICK_SECONDS) + 1 }, (_, k) => first + k * TICK_SECONDS);
  // the edges hold their value
  const value = (s, ts) => readings[s][metric][Math.min(Math.max(LAST - Math.round((at - ts) / TICK_SECONDS), 0), LAST)];
  return matrix(SERVICES.map((s) => ({ metric: { service: s }, values: stamps.map((ts) => [ts, String(value(s, ts))]) })));
}

/** An instant answer: the shop's call graph, one series per call; or, for each service the query names in quotes
    (every one when it names none), the ReplicaSet it has run on for days, and for the outage's root a new one as
    well, created a few minutes before its fault began. Any other query matches nothing. */
function instant(query, outage, at) {
  if (query.includes(DATA.graph_metric)) {
    return vector(at, Object.entries(CALLS).flatMap(([client, callees]) => callees.map((server) => [{ client, server }, 1])));
  }
  if (!query.includes(DATA.deploy_metric)) return vector(at, []);
  const named = SERVICES.filter((s) => query.includes(`"${s}"`));
  const services = named.length ? named : SERVICES;
  const lastGood = Math.floor(at / HOUR_SECONDS) * HOUR_SECONDS - DATA.last_good_seconds;
  const created = services.map((s) => [DATA.last_good[s], lastGood]);
  if (services.includes(outage.root)) {
    const began = at - (LAST - outage.onset) * TICK_SECONDS;
    created.push([outage.replicaset, began - DATA.deploy_lead_seconds]);
  }
  return vector(at, created.map(([replicaset, t]) => [{ namespace: DATA.namespace, replicaset }, t]));
}

/** The demo store's GET, as `storeGet` is a team store's: the outage in progress at `at` (unix seconds), or with
    `rolledBack` that outage replayed with the service rolled back. Any path but the two queries is refused. */
export function demoGet(at, rolledBack = null) {
  const outage = outageAt(at);
  const readings = readingsOf(outage, rolledBack);
  return async (url) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/api/v1/query_range')) return queryRange(searchParams, readings, at);
    if (pathname.endsWith('/api/v1/query')) return instant(searchParams.get('query') ?? '', outage, at);
    throw new Error(`the demo store has no ${pathname}`);
  };
}

/** Did rolling back `service` stop the demo outage investigated at `end`? The demo store has no "now" of its own, so
    the app's own store check (verifyStoreFix) reads the outage as it was, then the same 10 minutes replayed with the
    service rolled back. It says stopped or went on, never that only the symptoms stopped: the root's rollback replays
    the outage without its fault, and any other service's leaves it as it was. */
export async function verifyDemoFix(end, service, expected = null) {
  const found = await verifyStoreFix({ url: DEMO_URL, demo: true }, end, end, demoGet(end), 0, null, service, demoGet(end, service), expected);
  return { ...found, method: 'replay' };
}
