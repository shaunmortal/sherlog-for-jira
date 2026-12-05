// The controls with nothing (right) to find, on Claude: this app's engine on its monitoring path (eval/app-path.mjs,
// with the call graph) through the Anthropic API (eval/anthropic-chat.mjs), for
// - no-fault: the frozen sample's 60 windows from before any fault (eval/controls-rule.mjs cut them);
// - root-hidden: the same 60 outages with their cause gone from the store and the call graph;
// - stability: 30 of those outages, untouched, each investigated 3 times.
// A window or outage whose alarm does not fire is not investigated, as in the app ("No alarm fired"): its line says
// so, at no cost. Did Sherlog name a service on its own (answer) or hand over, and did repeated runs agree?
// One line per run in eval/records/controls-ai.jsonl; finished ones are skipped on a re-run, failed ones retried.
// Stops starting runs near the budget. `--plan` calls nothing: it counts the runs and estimates their cost.
//
//   node --env-file=PATH/.env eval/controls.mjs --budget-usd 30 [--workers 4]
//   node eval/controls.mjs --plan
import { existsSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { readDoc } from '../src/engine/incident.js';
import { graphRanking } from '../src/engine/checks.js';
import { alertText, runTool, systemPrompt, toolsFor } from '../src/engine/tools.js';
import { runBudgeted } from './anthropic-chat.mjs';
import { appIncident, frozenSample, investigateApp, withoutServices } from './app-path.mjs';
import { AI_SAMPLE, hiddenOf, noFaultDocs } from './controls-rule.mjs';
import { re2Docs } from './re2-docs.mjs';
import { load, STABILITY_RUNS } from './score.mjs';

const OUT = new URL('./records/controls-ai.jsonl', import.meta.url);
const STABILITY_SAMPLE = 10; // outages per system

/** Every run the controls make, the three controls taken in turn so a run the budget stops early covers each. */
export function plan(ids) {
  const sample = frozenSample(ids, AI_SAMPLE);
  const lists = [
    sample.map((id) => ({ control: 'no-fault', id })),
    sample.map((id) => ({ control: 'root-hidden', id })),
    frozenSample(ids, STABILITY_SAMPLE).flatMap((id) => Array.from({ length: STABILITY_RUNS }, (_, i) => ({ control: 'stability', id, run: i + 1 }))),
  ];
  return Array.from({ length: Math.max(...lists.map((l) => l.length)) }, (_, i) => lists.map((l) => l[i])).flat().filter(Boolean);
}

export const keyOf = (r) => `${r.control}|${r.case_id ?? r.id}|${r.run ?? 0}`;

/** The telemetry a run reads: `docs` the 252 outages, `nofault` the committed windows, `truth` causes by case id. */
function docOf({ control, id }, { docs, nofault, truth }) {
  if (control === 'no-fault') return nofault[id];
  if (control === 'root-hidden') return withoutServices(docs[id], hiddenOf(docs[id], truth.get(id)));
  return docs[id];
}

/** One run, as the app would make it: no alarm, no investigation. */
export async function runControl(task, chat, data) {
  const row = { control: task.control, case_id: task.id, ...(task.run ? { run: task.run } : {}) };
  try {
    const inc = await appIncident(docOf(task, data));
    row.alarm = inc.alarm;
    if (inc.alarm === null) return row;
    row.rule_top = graphRanking(inc)[0];
    Object.assign(row, await investigateApp(inc, chat));
  } catch (err) {
    row.error = err.message;
  }
  return row;
}

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
/** The first request's size in tokens (4 characters each): the prompt, the alert and the tool schemas. */
function promptTokens(inc) {
  return (systemPrompt(inc).length + alertText(inc, runTool(inc, 'top_anomalies', {}, 'c0')).length + JSON.stringify(toolsFor(inc)).length) / 4;
}

/** What the runs should cost, from what the 252 recorded RE2 runs cost (the engine of record, the same models and
    prices, reading logs too), scaled by how big the first request is here against theirs. */
export async function estimate(todo, data) {
  return estimateOf(await Promise.all(todo.map((t) => appIncident(docOf(t, data)))), data.docs);
}

/** The same for the Incidents a set of runs would investigate; `docs`, the 252 recorded RE2 documents. */
export function estimateOf(incs, docs) {
  const runs = incs.filter((inc) => inc.alarm !== null);
  const recorded = load('re2-sherlog.jsonl');
  const cost = (n) => mean(recorded.filter((r) => r.route.length === n).map((r) => r.cost_usd));
  const theirs = mean(recorded.map((r) => promptTokens(readDoc(structuredClone(docs[r.case_id])))));
  const scale = mean(runs.map(promptTokens)) / theirs;
  const app = load('re2-app-path.jsonl').filter((r) => r.graph);
  const handed = app.filter((r) => r.route.length === 2).length / app.length;
  const per = { haiku: cost(1), handed: cost(2) };
  return {
    runs: runs.length, skipped: incs.length - runs.length, tokens: Math.round(mean(runs.map(promptTokens))), theirs: Math.round(theirs), handed, per,
    low: runs.length * scale * (handed * per.handed + (1 - handed) * per.haiku), high: runs.length * scale * per.handed,
  };
}

async function main() {
  const { values } = parseArgs({ options: { 'budget-usd': { type: 'string' }, workers: { type: 'string', default: '4' }, plan: { type: 'boolean' } } });
  const truth = load('re2-truth.jsonl');
  const data = { docs: re2Docs(), nofault: noFaultDocs(), truth: new Map(truth.map((r) => [r.case_id, r.causes])) };
  const done = new Set(existsSync(OUT) ? readFileSync(OUT, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => !r.error).map(keyOf) : []);
  const todo = plan(truth.map((r) => r.case_id)).filter((t) => !done.has(keyOf(t)));
  if (values.plan) {
    const e = await estimate(todo, data);
    console.log(`${todo.length} runs to go: ${e.skipped} with no alarm (no investigation, no cost) and ${e.runs} investigations.`);
    console.log(`First request about ${e.tokens} tokens here, ${e.theirs} on the 252 recorded runs; they cost $${e.per.haiku.toFixed(4)} a run on Haiku `
      + `alone and $${e.per.handed.toFixed(4)} when handed to Opus. Estimate: $${e.low.toFixed(2)} with hand-overs as on the app path's own outages `
      + `(${Math.round(100 * e.handed)}%), $${e.high.toFixed(2)} if every run is handed over.`);
    return;
  }
  const budget = Number(values['budget-usd']);
  if (!(budget > 0)) throw new Error('usage: controls.mjs --budget-usd N [--workers 4], or --plan');
  await runBudgeted(todo, (task, chat) => runControl(task, chat, data), { budget, workers: Number(values.workers), out: OUT });
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
