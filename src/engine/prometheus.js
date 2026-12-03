// Reading a team's Prometheus-compatible store straight from Atlassian, ported from the engine of record
// (connect.fetch_document, promdoc.py): four query_range queries for the 10 minutes ending at the incident, each
// series resampled onto the 120 ticks of 5 s (one missing reading is filled with a straight line, longer gaps are
// refused rather than invented), into a sherlog-incident/1 document. `get` fetches one URL (Forge's fetch).
import { FORMAT, METRICS, SERVICES, TICK_SECONDS, WINDOW_TICKS } from './incident.js';
import { fixed } from './pynum.js';

const STEP_SECONDS = TICK_SECONDS;
const WINDOW_SECONDS = WINDOW_TICKS * TICK_SECONDS;
const MAX_GAP_SECONDS = 2 * TICK_SECONDS; // between two samples
const MAX_EDGE_SECONDS = TICK_SECONDS; // before the first sample or after the last
const LIMITS = { latency_ms: [0.1, null], error_rate: [0.0, 1.0], cpu_pct: [0.0, 100.0], memory_mb: [1.0, null] };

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
    if (!points.length) throw new Error(`${service} ${metric} has no finite samples`);
    out.set(`${service}|${metric}`, points);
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

function resample(points, ticks, where) {
  const times = points.map(([t]) => t);
  return ticks.map((tick) => {
    const i = bisectRight(times, tick);
    const before = i ? points[i - 1] : null;
    const after = i < points.length ? points[i] : null;
    if (before && before[0] === tick) return before[1];
    const start = before ? before[0] : tick;
    const end = after ? after[0] : tick;
    if (end - start > (before && after ? MAX_GAP_SECONDS : MAX_EDGE_SECONDS)) {
      throw new Error(`${where} has no samples from ${when(start)} to ${when(end)} (${fixed(end - start, 0)} s); only one missing reading is filled, so query with step=${TICK_SECONDS}s`);
    }
    if (before && after) return before[1] + ((after[1] - before[1]) * (tick - start)) / (end - start);
    return (before ?? after)[1];
  });
}

function clamp(metric, value) {
  const [lo, hi] = LIMITS[metric];
  return hi === null ? Math.max(lo, value) : Math.min(hi, Math.max(lo, value));
}

/** With no call graph given: the shop's when the store holds exactly the shop's services, else each service found,
    calling nothing (Sherlog then cannot tell a cause from a service it slowed down; `calls` adds that). */
function graphFor(found) {
  const same = found.size === SERVICES.length && SERVICES.every((s) => found.has(s));
  return same ? null : Object.fromEntries([...found].sort().map((s) => [s, []]));
}

/** The sherlog-incident/1 document for the 10 minutes ending at `end` (unix seconds). `source`: {url, queries,
    service_label, calls, rename}; `get(url)` resolves to the parsed answer. */
export async function fetchDocument(source, end, get) {
  const label = source.service_label || 'service';
  const rename = source.rename ?? {};
  const services = source.calls ? Object.keys(source.calls) : null;
  const start = end - WINDOW_SECONDS;
  const series = new Map();
  for (const metric of METRICS) {
    // a step of margin on each side, so resampling has a sample at both edges of the window
    const answer = await get(queryUrl(source.url, source.queries[metric], start - STEP_SECONDS, end + STEP_SECONDS));
    for (const [key, points] of loadMatrix(answer, metric, label, rename, services)) series.set(key, points);
  }
  const calls = source.calls ?? graphFor(new Set([...series.keys()].map((k) => k.split('|')[0])));
  const names = calls ? Object.keys(calls) : SERVICES;
  const missing = names.flatMap((s) => METRICS.filter((m) => !series.has(`${s}|${m}`)).map((m) => `${s} ${m}`));
  if (missing.length) throw new Error(`no data for ${missing.length} series: ${missing.join(', ')}`);
  const ticks = Array.from({ length: WINDOW_TICKS }, (_, k) => end - (WINDOW_TICKS - 1 - k) * TICK_SECONDS);
  return {
    format: FORMAT,
    tick_seconds: TICK_SECONDS,
    ...(calls === null ? {} : { calls }),
    series: Object.fromEntries(names.map((s) => [s, Object.fromEntries(METRICS.map((m) => [m, resample(series.get(`${s}|${m}`), ticks, `${s} ${m}`).map((v) => clamp(m, v))]))])),
    logs: [],
  };
}
