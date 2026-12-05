// This app's own monitoring path over a recorded case: the case's telemetry served by a fake Prometheus store and
// read back by the app's fetchDocument (four metrics, no logs), as eval/live.mjs and eval/controls.mjs measure it.
import { createHash } from 'node:crypto';
import { readDoc } from '../src/engine/incident.js';
import { fetchDocument } from '../src/engine/prometheus.js';
import { investigateAuto } from '../src/engine/agent.js';

export const END = 1_765_000_000;
const FROM = { latency_ms: ['latency_ms', 1], error_rate: ['error_rate', 1], cpu_pct: ['cpu', 1], memory_mb: ['mem', 1 / 1048576] };
export const QUERIES = Object.fromEntries(Object.keys(FROM).map((q) => [q, q]));

/** A Prometheus query_range endpoint over one case, its last tick at END: one series per service that reports the
    metric. `from`: for each of the app's four queries, the document's metric and its scale (RE2's by default). */
export const storeOf = (doc, from = FROM) => async (url) => {
  const p = new URL(url).searchParams;
  const [m, k] = from[p.get('query')];
  const at = (i) => END - (119 - i) * 5;
  const result = Object.entries(doc.series).filter(([, ms]) => m in ms).map(([service, ms]) => {
    const v = ms[m].map((x) => x * k);
    const points = [[at(-1), v[0]], ...v.map((x, i) => [at(i), x]), [at(120), v[119]]];
    return { metric: { service }, values: points.filter(([t]) => Number(p.get('start')) <= t && t <= Number(p.get('end'))).map(([t, x]) => [t, String(x)]) };
  });
  return { status: 'success', data: { resultType: 'matrix', result } };
};

/** The Incident the app reads from a store holding `doc`, given the case's call graph or not. */
export async function appIncident(doc, graph = true) {
  return readDoc(await fetchDocument({ url: 'https://prom.example', queries: QUERIES, ...(graph ? { calls: doc.calls } : {}) }, END, storeOf(doc)));
}

/** The app's investigation of `inc` on `chat`, as a record keeps it: the first suspect the verifier accepted, the
    answer or the hand-over, how sure the first suspect was, and which models ran. */
export async function investigateApp(inc, chat) {
  const verdict = (await investigateAuto(inc, chat)).find((e) => e.type === 'verdict');
  return { top: verdict.causes.filter((c) => c.verified)[0]?.service ?? null, answer: verdict.answer ?? null,
    escalation: verdict.escalation ?? null, confidence: verdict.causes[0]?.confidence ?? null, route: verdict.route };
}

/** The case with `hidden` services gone from its telemetry and its call graph, edges to them included: a cause
    outside what Sherlog can see (a dependency, DNS, a zone with no telemetry of its own in the store). */
export function withoutServices(doc, hidden) {
  const gone = new Set(hidden);
  const keep = (s) => !gone.has(s);
  return {
    ...doc,
    calls: Object.fromEntries(Object.entries(doc.calls).filter(([s]) => keep(s)).map(([s, callees]) => [s, callees.filter(keep)])),
    series: Object.fromEntries(Object.entries(doc.series).filter(([s]) => keep(s))),
  };
}

const hash = (id) => createHash('sha256').update(id).digest('hex');

/** The frozen sample: per system, the `perSystem` case ids that hash lowest, the systems taken in turn, so a run a
    budget stops early is still balanced across them. */
export function frozenSample(ids, perSystem) {
  const lists = Object.values(Object.groupBy(ids, (id) => id.split('-')[1]))
    .map((list) => [...list].sort((a, b) => (hash(a) < hash(b) ? -1 : 1)).slice(0, perSystem));
  return lists[0].flatMap((_, i) => lists.map((list) => list[i])).filter(Boolean);
}
