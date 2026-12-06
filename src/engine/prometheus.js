// Reading a team's Prometheus-compatible store straight from Atlassian, ported from the engine of record
// (connect.fetch_document, promdoc.py): four query_range queries for the 10 minutes ending at the incident, each
// series resampled onto the 120 ticks of 5 s (one missing reading is filled with a straight line, longer gaps are
// refused rather than invented), into a sherlog-incident/1 document. `get` fetches one URL (Forge's fetch).
// A service is kept when the store has at least one of the four for it (a database has no HTTP latency); a metric
// it lacks is left out, never invented.
import { checkCalls, FORMAT, METRICS, SERVICES, TICK_SECONDS, WINDOW_TICKS } from './incident.js';
import { fixed } from './pynum.js';

const STEP_SECONDS = TICK_SECONDS;
const WINDOW_SECONDS = WINDOW_TICKS * TICK_SECONDS;
const MAX_GAP_SECONDS = 2 * TICK_SECONDS; // between two samples
const MAX_EDGE_SECONDS = TICK_SECONDS; // before the first sample or after the last
const LIMITS = { latency_ms: [0.1, null], error_rate: [0.0, 1.0], cpu_pct: [0.0, 100.0], memory_mb: [1.0, null] };
// A team's CPU is summed over its instances and cores, so it passes 100%, and its CPU and memory are not on the
// simulator's scale. Under names of their own they get no cap and the noise floor of an upload's own metric (1% of
// the level), not the simulator's fixed one. Sherlog's demo store serves the simulator, so it keeps its names.
const STORE_NAMES = { latency_ms: 'latency_ms', error_rate: 'error_rate', cpu_pct: 'cpu', memory_mb: 'memory' };

const when = (t) => `${new Date(t * 1000).toISOString().slice(11, 19)} UTC`;

export function queryUrl(url, promql, start, end) {
  const params = new URLSearchParams({ query: promql, start: fixed(start, 3), end: fixed(end, 3), step: `${STEP_SECONDS}s` });
  return `${url}/api/v1/query_range?${params}`;
}

/** (service|metric) -> its samples [t, v] in time order, from one query_range answer. Every service is taken
    when `services` is null. */
function loadMatrix(answer, metric, label, rename, services) {
  const data = answer?.data ?? {};
  if (answer?.status !== 'success' || data.resultType !== 'matrix') throw new Error('expected a successful query_range answer with resultType "matrix"');
  const out = new Map();
  for (const result of data.result ?? []) {
    const labels = result.metric ?? {};
    const raw = labels[label];
    if (raw === undefined) throw new Error(`a series has no "${label}" label: aggregate by it, e.g. sum by (${label}) (...)`);
    const service = rename[raw] ?? raw;
    if (services !== null && !services.includes(service)) {
      throw new Error(`a series has service "${service}" (label "${label}"), not one of the services in your call graph; add it or leave it out of the query`);
    }
    if (out.has(`${service}|${metric}`)) throw new Error(`two series for ${service} ${metric}: aggregate them in the query, e.g. avg by (${label}) (...)`);
    const points = (result.values ?? []).map(([t, v]) => [Number(t), Number(v)]).filter(([, v]) => Number.isFinite(v))
      .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    // only NaN (an idle service's latency is 0/0): the service does not report it, as if the series were absent
    if (points.length) out.set(`${service}|${metric}`, points);
  }
  return out;
}

/** bisect.bisect_right over sorted times. */
function bisectRight(times, x) {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (x < times[mid]) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** How far apart two samples may be, and how far the first or last from a tick, for a straight line to fill the
    ticks between; `advice` ends the refusal of a longer gap. A store's own: one missing reading of its 5 s steps. */
export const STORE_GAPS = { gap: MAX_GAP_SECONDS, edge: MAX_EDGE_SECONDS,
  advice: `only one missing reading is filled, so query with step=${TICK_SECONDS}s` };

function resample(points, ticks, where, gaps) {
  const times = points.map(([t]) => t);
  return ticks.map((tick) => {
    const i = bisectRight(times, tick);
    const before = i ? points[i - 1] : null;
    const after = i < points.length ? points[i] : null;
    if (before && before[0] === tick) return before[1];
    const start = before ? before[0] : tick;
    const end = after ? after[0] : tick;
    if (end - start > (before && after ? gaps.gap : gaps.edge)) {
      throw new Error(`${where} has no samples from ${when(start)} to ${when(end)} (${fixed(end - start, 0)} s); ${gaps.advice}`);
    }
    if (before && after) return before[1] + ((after[1] - before[1]) * (tick - start)) / (end - start);
    return (before ?? after)[1];
  });
}

function clamp(metric, value) {
  if (!Object.hasOwn(LIMITS, metric)) return value;
  const [lo, hi] = LIMITS[metric];
  return hi === null ? Math.max(lo, value) : Math.min(hi, Math.max(lo, value));
}

/** With no call graph given: the shop's when the store holds exactly the shop's services, else each service found,
    calling nothing (Sherlog then cannot tell a cause from a service it slowed down; `calls` adds that). */
function graphFor(found) {
  const same = found.size === SERVICES.length && SERVICES.every((s) => found.has(s));
  return same ? null : Object.fromEntries([...found].sort().map((s) => [s, []]));
}

/** The call graph over the services found: one the store has nothing for is left out, and its callers call what it
    called instead, so a chain through it still holds. */
function keptGraph(calls, found) {
  // each left-out service is walked once per caller: a second visit could only repeat callees already listed
  const reach = (s, seen) => calls[s].flatMap((c) => {
    if (found.has(c)) return [c];
    if (seen.has(c)) return [];
    seen.add(c);
    return reach(c, seen);
  });
  return Object.fromEntries(Object.keys(calls).filter((s) => found.has(s)).map((s) => [s, [...new Set(reach(s, new Set([s])))].filter((c) => c !== s)]));
}

/** The sherlog-incident/1 document for the 10 minutes ending at `end` (unix seconds). `source`: {url, queries,
    service_label, calls, rename, simulated}; `get(url)` resolves to the parsed answer. */
export async function fetchDocument(source, end, get) {
  const label = source.service_label || 'service';
  const rename = source.rename ?? {};
  if (source.calls) checkCalls(source.calls);
  const services = source.calls ? Object.keys(source.calls) : null;
  const start = end - WINDOW_SECONDS;
  const series = new Map();
  for (const metric of METRICS) {
    // a step of margin on each side, so resampling has a sample at both edges of the window
    const answer = await get(queryUrl(source.url, source.queries[metric], start - STEP_SECONDS, end + STEP_SECONDS));
    for (const [key, points] of loadMatrix(answer, metric, label, rename, services)) series.set(key, points);
  }
  return documentOf(source, series, end);
}

/** The document from each (service|metric)'s samples [t, v] in time order, read by any source (a store, or Datadog:
    src/datadog.js): the services found, the call graph over them, and the 120 readings of each, filled within `gaps`.
    `source`: {calls, simulated}. */
export function documentOf(source, series, end, gaps = STORE_GAPS) {
  const found = new Set([...series.keys()].map((k) => k.split('|')[0]));
  if (!found.size) throw new Error('no data: none of the queries returned a series for these 10 minutes');
  const calls = source.calls ? keptGraph(source.calls, found) : graphFor(found);
  const names = calls ? Object.keys(calls) : SERVICES;
  const has = (s, m) => series.has(`${s}|${m}`);
  const reported = METRICS.filter((m) => names.some((s) => has(s, m)));
  const as = (m) => (source.simulated ? m : STORE_NAMES[m]);
  const complete = source.simulated && names.every((s) => METRICS.every((m) => has(s, m)));
  const ticks = Array.from({ length: WINDOW_TICKS }, (_, k) => end - (WINDOW_TICKS - 1 - k) * TICK_SECONDS);
  return {
    format: FORMAT,
    tick_seconds: TICK_SECONDS,
    ...(calls === null ? {} : { calls }),
    ...(complete ? {} : { metrics: reported.map(as) }),
    series: Object.fromEntries(names.map((s) => [s, Object.fromEntries(reported.filter((m) => has(s, m)).map((m) => [as(m), resample(series.get(`${s}|${m}`), ticks, `${s} ${as(m)}`, gaps).map((v) => clamp(as(m), v))]))])),
    logs: [],
  };
}
