// The live eval of this app's own monitoring path: RCAEval RE2 test cases served by a fake Prometheus store, read by
// the app's fetchDocument (four metrics, no logs), investigated by the app's engine on Claude through the Anthropic
// API (eval/anthropic-chat.mjs), with the case's call graph and without. One line per case and condition in
// eval/records/re2-app-path.jsonl; finished ones are skipped on a re-run. Stops starting cases near the budget.
//
//   node --env-file=PATH/.env eval/live.mjs RE2_DOCS_DIR --budget-usd 8 [--per-system 30] [--workers 4]
import { existsSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { zscoreRanking } from '../src/engine/incident.js';
import { graphRanking } from '../src/engine/checks.js';
import { runBudgeted } from './anthropic-chat.mjs';
import { appIncident, frozenSample, investigateApp } from './app-path.mjs';
import { load } from './score.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  'budget-usd': { type: 'string' }, 'per-system': { type: 'string', default: '30' }, workers: { type: 'string', default: '4' } } });
const DOCS = positionals[0];
const BUDGET = Number(values['budget-usd']);
if (!DOCS || !(BUDGET > 0)) throw new Error('usage: live.mjs RE2_DOCS_DIR --budget-usd N');
const OUT = new URL('./records/re2-app-path.jsonl', import.meta.url);

const sample = frozenSample(load('re2-truth.jsonl').map((r) => r.case_id), Number(values['per-system']));
const doneKeys = existsSync(OUT) ? readFileSync(OUT, 'utf8').trim().split('\n').filter(Boolean).map((l) => {
  const r = JSON.parse(l);
  return `${r.case_id}|${r.graph}`;
}) : [];
const done = new Set(doneKeys);
const todo = sample.flatMap((id) => [true, false].map((graph) => ({ id, graph }))).filter((t) => !done.has(`${t.id}|${t.graph}`));

await runBudgeted(todo, async ({ id, graph }, chat) => {
  const doc = JSON.parse(readFileSync(`${DOCS}/${id}.json`, 'utf8'));
  const row = { case_id: id, graph };
  try {
    const inc = await appIncident(doc, graph);
    row.zscore_top = zscoreRanking(inc)[0] ?? null;
    row.rule_top = graphRanking(inc)[0] ?? null;
    Object.assign(row, await investigateApp(inc, chat));
  } catch (err) {
    row.error = err.message;
  }
  return row;
}, { budget: BUDGET, workers: Number(values.workers), out: OUT });
