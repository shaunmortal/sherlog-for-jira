// This app's own monitoring path over a recorded case: the case's telemetry served by a fake Prometheus store and
// read back by the app's fetchDocument (four metrics), as eval/live.mjs and eval/controls.mjs measure it; and with
// `logs`, the case's own log lines served by a fake Loki and read by the app's withLogs (src/run.js, src/loki.js).
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { WINDOW_TICKS, TICK_SECONDS, readDoc, zscoreRanking } from '../src/engine/incident.js';
import { fetchDocument } from '../src/engine/prometheus.js';
import { investigateAuto } from '../src/engine/agent.js';
import { graphRanking } from '../src/engine/checks.js';
import { LOG_LINES_SHOWN, runTool } from '../src/engine/tools.js';
import { MARK } from '../src/engine/shield.js';
import { firstLookOf } from '../src/evidence.js';
import { nothingStandsOut } from '../src/nothing-stands-out.js';
import { withLogs } from '../src/run.js';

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

/** The Loki settings the app is given beside the fake store: its URL and LogQL, by the label the fake Loki keeps. */
export const LOKI = { url: 'https://loki.example', query: '{service_name="$service"}' };
const TICK0_MS = (END - (WINDOW_TICKS - 1) * TICK_SECONDS) * 1000;
const MS_PER_TICK = TICK_SECONDS * 1000;

/** A Loki query_range endpoint over one case, answering as Grafana Loki does (src/loki.js quotes its API): the
    case's own log lines, the WARN and ERROR lines the engine of record kept, one stream per service. Each line is at
    its tick's time plus a millisecond for every line before it in the case (at most 1,181, so inside the tick), so
    their order holds. Start is inclusive, end exclusive, `limit` lines at most, the newest first when backward. */
export const lokiOf = (doc) => async (url) => {
  const p = new URL(url).searchParams;
  const service = p.get('query').match(/^\{service_name="([^"]+)"\}$/)[1];
  const [start, end] = [BigInt(p.get('start')), BigInt(p.get('end'))];
  const lines = (doc.logs ?? []).map((l, i) => ({ ns: BigInt(TICK0_MS + l.tick * MS_PER_TICK + i) * 1_000_000n, ...l }))
    .filter((l) => l.service === service && start <= l.ns && l.ns < end);
  const values = (p.get('direction') === 'backward' ? lines.toReversed() : lines).slice(0, Number(p.get('limit'))).map((l) => [String(l.ns), l.text]);
  return { status: 'success', data: { resultType: 'streams', result: values.length ? [{ stream: { service_name: service }, values }] : [] } };
};

/** The document the app reads from a store holding `doc`, given the case's call graph or not, and with `logs` its
    lines from a Loki holding them, read as a run reads them (src/run.js withLogs). */
export async function appDocument(doc, graph = true, logs = false) {
  const read = await fetchDocument({ url: 'https://prom.example', queries: QUERIES, ...(graph ? { calls: doc.calls } : {}) }, END, storeOf(doc));
  return logs ? (await withLogs({ loki: LOKI }, read, 0, END, lokiOf(doc))).doc : read;
}

/** The Incident the app reads from a store holding `doc` (appDocument). */
export async function appIncident(doc, graph = true, logs = false) {
  return readDoc(await appDocument(doc, graph, logs));
}

/** What the app decides before Claude is asked, none of it from logs: both no-AI rankings, the first look and whether
    nothing stands out; null with no alarm. */
const noAi = (inc) => (inc.alarm === null ? null
  : { zscore: zscoreRanking(inc), graph: graphRanking(inc), firstLook: firstLookOf(inc), nothing: nothingStandsOut(inc) });

/** The services a get_logs call on `service` showed abnormal when the committed runs were recorded: any two WARN or
    ERROR lines about one among the service's newest LOG_LINES_SHOWN, whenever written. Today's rule
    (src/engine/tools.js logsShow) holds them to the service's healthy minutes, as a metric is. */
export function showedThen(inc, service) {
  const shown = inc.logs.filter((l) => l.service === service && l.tick <= inc.now && l.level !== 'INFO').slice(-LOG_LINES_SHOWN);
  const about = Object.groupBy(shown.filter((l) => l.text !== MARK), (l) => l.about);
  return Object.keys(about).filter((s) => about[s].length >= 2);
}

/** What reading the logs changes before Claude is asked, case by case (with the call graph), at no cost: the lines
    read up to the cut-off, whether a true cause (`causesOf(id)`) wrote any, whether a get_logs call on any service
    would show a true cause abnormal (so the verifier could accept it from logs), how many services that are no cause
    such calls would show abnormal, both also under the rule of the recordings' day (`showedThen`), and whether
    anything decided without AI moved. */
export async function logsChange(ids, docOf, causesOf) {
  const rows = [];
  for (const id of ids) {
    const [without, read] = [await appIncident(docOf(id)), await appIncident(docOf(id), true, true)];
    const causes = causesOf(id);
    const asked = (showsOf) => (read.alarm === null ? [] : [...new Set(read.services.flatMap(showsOf))]);
    const [shows, then] = [asked((s) => [...runTool(read, 'get_logs', { service: s }, 'c1').shows]), asked((s) => showedThen(read, s))];
    const others = (shown) => shown.filter((s) => !causes.includes(s)).length;
    rows.push({ id, lines: read.logs.length, causeWrote: read.logs.some((l) => causes.includes(l.service)),
      causeShown: causes.some((s) => shows.includes(s)), causeShownThen: causes.some((s) => then.includes(s)),
      othersShown: others(shows), othersShownThen: others(then), moved: !isDeepStrictEqual(noAi(without), noAi(read)) });
  }
  return rows;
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

/** A run that gave no answer because it failed (a lost connection or an error with no status, with no verdict from
    either model: the agent's own "investigation failed" hand-over, or an error before it): not a verdict, so never
    scored as one. A cheap model's verdict handed over because the strong one could not be reached is a hand-over. */
export const failedRun = (r) => !!r.error || String(r.escalation ?? '').startsWith('investigation failed');

/** The records split into the runs that answered or handed over, and those that failed, to set aside and run again. */
export function setAsideFailed(rows) {
  return { kept: rows.filter((r) => !failedRun(r)), failed: rows.filter(failedRun) };
}

/** The frozen sample: per system, the `perSystem` case ids that hash lowest, the systems taken in turn, so a run a
    budget stops early is still balanced across them. */
export function frozenSample(ids, perSystem) {
  const lists = Object.values(Object.groupBy(ids, (id) => id.split('-')[1]))
    .map((list) => [...list].sort((a, b) => (hash(a) < hash(b) ? -1 : 1)).slice(0, perSystem));
  return lists[0].flatMap((_, i) => lists.map((list) => list[i])).filter(Boolean);
}
