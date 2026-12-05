// The live eval of this app's own monitoring path: RCAEval RE2 test cases served by a fake Prometheus store, read by
// the app's fetchDocument (four metrics, no logs), investigated by the app's engine on Claude through the Anthropic
// API (eval/anthropic-chat.mjs), with the case's call graph and without. One line per case and condition in
// eval/records/re2-app-path.jsonl; finished ones are skipped on a re-run. Stops starting cases near the budget. A run
// that failed with no answer (failedRun) is not a verdict: the next run moves it to the matching -failed.jsonl, kept as
// a record, and runs that case again.
// With --logs, one condition instead: the call graph and the case's own log lines, served by a fake Loki and read as
// a run reads them (eval/app-path.mjs lokiOf, src/run.js withLogs), one line per case in
// eval/records/re2-app-path-logs.jsonl. --plan calls nothing: it counts the runs and estimates their cost
// (eval/controls.mjs estimateOf), and with --logs measures what the logs change before Claude is asked (logsChange).
//
//   node --env-file=PATH/.env eval/live.mjs RE2_DOCS_DIR --budget-usd 8 [--per-system 30] [--workers 4] [--logs]
//   node eval/live.mjs RE2_DOCS_DIR --plan [--per-system 30] [--logs]
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { zscoreRanking } from '../src/engine/incident.js';
import { graphRanking } from '../src/engine/checks.js';
import { runBudgeted } from './anthropic-chat.mjs';
import { appIncident, failedRun, frozenSample, investigateApp, logsChange, setAsideFailed } from './app-path.mjs';
import { estimateOf } from './controls.mjs';
import { re2Docs } from './re2-docs.mjs';
import { load } from './score.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  'budget-usd': { type: 'string' }, 'per-system': { type: 'string', default: '30' }, workers: { type: 'string', default: '4' },
  logs: { type: 'boolean' }, plan: { type: 'boolean' } } });
const DOCS = positionals[0];
const BUDGET = Number(values['budget-usd']);
if (!DOCS || !(values.plan || BUDGET > 0)) throw new Error('usage: live.mjs RE2_DOCS_DIR --budget-usd N [--logs], or --plan');
const LOGS = !!values.logs;
const OUT = new URL(LOGS ? './records/re2-app-path-logs.jsonl' : './records/re2-app-path.jsonl', import.meta.url);
const FAILED = new URL(LOGS ? './records/re2-app-path-logs-failed.jsonl' : './records/re2-app-path-failed.jsonl', import.meta.url);
const CONDITIONS = LOGS ? [{ graph: true, logs: true }] : [{ graph: true }, { graph: false }];
const keyOf = (r) => `${r.case_id ?? r.id}|${r.graph}`;

const truth = load('re2-truth.jsonl');
const sample = frozenSample(truth.map((r) => r.case_id), Number(values['per-system']));
const lines = (rows) => rows.map((r) => `${JSON.stringify(r)}\n`).join('');
const { kept, failed } = setAsideFailed(existsSync(OUT) ? readFileSync(OUT, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
if (failed.length && !values.plan) {
  appendFileSync(FAILED, lines(failed));
  writeFileSync(OUT, lines(kept));
  console.log(`${failed.length} failed runs set aside in ${FAILED.pathname.split('/').pop()}, to run again.`);
}
const done = new Set(kept.map(keyOf));
const todo = sample.flatMap((id) => CONDITIONS.map((c) => ({ id, ...c }))).filter((t) => !done.has(keyOf(t)));
const docOf = (id) => JSON.parse(readFileSync(`${DOCS}/${id}.json`, 'utf8'));

if (values.plan) {
  const e = estimateOf(await Promise.all(todo.map((t) => appIncident(docOf(t.id), t.graph, !!t.logs))), re2Docs());
  console.log(`${todo.length} runs to go: ${e.skipped} with no alarm (no investigation, no cost) and ${e.runs} investigations.`);
  if (e.runs) console.log(`First request about ${e.tokens} tokens here, ${e.theirs} on the 252 recorded runs (which read logs too); they cost `
    + `$${e.per.haiku.toFixed(4)} a run on Haiku alone and $${e.per.handed.toFixed(4)} when handed to Opus. Estimate: `
    + `$${e.low.toFixed(2)} with hand-overs as on the app path's own outages (${Math.round(100 * e.handed)}%), $${e.high.toFixed(2)} `
    + 'if every run is handed over.');
  if (LOGS) {
    const causes = new Map(truth.map((r) => [r.case_id, r.causes]));
    const rows = await logsChange(sample, docOf, (id) => causes.get(id));
    const count = (key) => rows.filter((r) => r[key]).length;
    console.log(`Free, before Claude is asked, on the ${rows.length} cases: ${rows.reduce((a, r) => a + r.lines, 0)} log lines read up to the `
      + `cut-off, in ${rows.filter((r) => r.lines).length} cases; a true cause wrote some in ${count('causeWrote')}, and the logs tool `
      + `alone would show a true cause abnormal in ${count('causeShown')}. Anything decided without AI moved in ${count('moved')}.`);
  }
} else {
  await runBudgeted(todo, async ({ id, graph }, chat) => {
    const row = { case_id: id, graph, ...(LOGS ? { logs: true } : {}) };
    try {
      const inc = await appIncident(docOf(id), graph, LOGS);
      row.zscore_top = zscoreRanking(inc)[0] ?? null;
      row.rule_top = graphRanking(inc)[0] ?? null;
      if (LOGS) row.log_lines = inc.logs.length;
      Object.assign(row, await investigateApp(inc, chat));
      if (failedRun(row)) row.error = row.escalation;
    } catch (err) {
      row.error = err.message;
    }
    return row;
  }, { budget: BUDGET, workers: Number(values.workers), out: OUT });
}
