// Controls with nothing (right) to find, measured without AI on this app's monitoring path (eval/app-path.mjs, with
// the case's call graph): what the alarm does, what the no-AI rule names and whether the blast-radius check objects.
//
// - No fault: for each of the 252 RE2 test cases, the 10 minutes ending 60 s before its fault was injected (RCAEval
//   records 12 minutes before each injection). Cut by the engine of record's own converter with the stated time moved
//   6 minutes earlier: `python -I -B scripts/benchmark/convert.py TASKS/re2-ob OUT --shift-seconds -360`, and the
//   same for re2-ss and re2-tt. The call graph is from spans before that time.
// - Root hidden: each of the 252 RE2 outages (eval/fixtures) with every service the scorer counts as its cause gone
//   from the store and from the call graph, so the cause is outside what Sherlog can see. Any service named is wrong.
//
// Writes eval/records/controls-no-fault.jsonl and controls-root-hidden.jsonl, and into eval/fixtures the no-fault
// windows of the frozen 60-case sample (eval/app-path.mjs), only the four metrics the app reads, for CI and
// eval/controls.mjs:
//
//   node eval/controls-rule.mjs NO_FAULT_DOCS_DIR
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { ALARM_SUSTAIN_TICKS, ALARM_Z } from '../src/engine/incident.js';
import { blastRadius, graphRanking } from '../src/engine/checks.js';
import { appIncident, frozenSample, withoutServices } from './app-path.mjs';
import { fold, load } from './score.mjs';
import { re2Docs } from './re2-docs.mjs';
import { fixture } from './recorded.mjs';

const NO_FAULT_FIXTURE = 're2-no-fault-60.json.gz';
export const AI_SAMPLE = 20; // per system: the windows eval/controls.mjs may run, and whose telemetry is committed
const APP_METRICS = ['latency_ms', 'error_rate', 'cpu', 'mem']; // what eval/app-path.mjs serves

/** The readings that set the alarm off: abnormal for the sustained ticks ending at it. */
function firedBy(inc) {
  const ticks = Array.from({ length: ALARM_SUSTAIN_TICKS }, (_, k) => inc.alarm - k);
  return inc.services.flatMap((s) => inc.measured[s].filter((m) => ticks.every((t) => inc.z(s, m, t) >= ALARM_Z)).map((m) => `${s} ${m}`));
}

/** What the app does with no AI: the alarm, and when it fires, the first look's top suspect and its blast radius. */
async function ruleOn(doc) {
  const inc = await appIncident(doc);
  if (inc.alarm === null) return { alarm: null };
  const top = graphRanking(inc)[0];
  const { abnormal, unexplained } = blastRadius(inc, top);
  return { alarm: inc.alarm, fired: firedBy(inc), rule_top: top, abnormal, unexplained };
}

export const noFaultRow = async (caseId, doc) => ({ case_id: caseId, ...(await ruleOn(doc)) });

/** The services the scorer counts as one of `causes` (RCAEval folds `user-db` into `user`). */
export const hiddenOf = (doc, causes) => Object.keys(doc.series).filter((s) => causes.map(fold).includes(fold(s)));

/** The outage with its cause out of sight, beside the same outage with it in view. */
export async function rootHiddenRow(caseId, doc, causes) {
  const hidden = hiddenOf(doc, causes);
  const row = await ruleOn(withoutServices(doc, hidden));
  const callsHidden = row.alarm !== null && doc.calls[row.rule_top].some((c) => hidden.includes(c));
  return { case_id: caseId, hidden, ...row, ...(row.alarm === null ? {} : { calls_hidden: callsHidden }), visible: await ruleOn(doc) };
}

/** The committed no-fault windows: what the app path reads of them, nothing else. */
export const noFaultDocs = () => fixture(NO_FAULT_FIXTURE);

async function main(dir) {
  const truth = load('re2-truth.jsonl');
  const lines = async (rows) => (await Promise.all(rows)).map((r) => JSON.stringify(r)).join('\n') + '\n';
  const nofault = Object.fromEntries(truth.map(({ case_id: id }) => [id, JSON.parse(readFileSync(`${dir}/${id}.json`, 'utf8'))]));
  writeFileSync(new URL('./records/controls-no-fault.jsonl', import.meta.url), await lines(truth.map(({ case_id: id }) => noFaultRow(id, nofault[id]))));
  const docs = re2Docs();
  writeFileSync(new URL('./records/controls-root-hidden.jsonl', import.meta.url),
    await lines(truth.map(({ case_id: id, causes }) => rootHiddenRow(id, docs[id], causes))));
  const slim = (doc) => ({ calls: doc.calls, series: Object.fromEntries(Object.entries(doc.series)
    .map(([s, ms]) => [s, Object.fromEntries(APP_METRICS.filter((m) => m in ms).map((m) => [m, ms[m]]))]).filter(([, ms]) => Object.keys(ms).length)) });
  const sample = frozenSample(truth.map((r) => r.case_id), AI_SAMPLE);
  const packed = gzipSync(JSON.stringify(Object.fromEntries(sample.map((id) => [id, slim(nofault[id])]))), { level: 9 });
  writeFileSync(new URL(`./fixtures/${NO_FAULT_FIXTURE}`, import.meta.url), packed);
  console.log(`${truth.length} no-fault and ${truth.length} root-hidden rows; ${sample.length} no-fault windows committed, ${packed.length} bytes`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!process.argv[2]) throw new Error('usage: controls-rule.mjs NO_FAULT_DOCS_DIR');
  await main(process.argv[2]);
}
