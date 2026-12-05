// "Nothing stands out" (src/nothing-stands-out.js) with Claude, on cases held out when the rule was set: this app's
// engine on its monitoring path (eval/app-path.mjs, with the call graph) through the Anthropic API
// (eval/anthropic-chat.mjs), as eval/controls.mjs runs it. Every case whose alarm fires is investigated whatever the
// rule says, and its line also says whether the rule stops it before Claude is asked (its frozen record,
// eval/records/nothing-stands-out-*.jsonl), so the lines give both sides: on quiet windows and hidden causes, the
// services Claude would have named that the rule keeps it from naming, and those it still names; on real outages,
// the right answers the rule would lose.
// - no-fault: held-out windows from before any fault (their telemetry is not committed: NO_FAULT_DOCS_DIR, cut as
//   eval/controls-rule.mjs says);
// - root-hidden: held-out outages with their cause gone from the store and the call graph;
// - real: held-out outages as the app reads them.
// The held-out ids are the 192 RE2 test cases outside the design sample (eval/controls-rule.mjs AI_SAMPLE); of them
// `--per-system` per system, picked as eval/app-path.mjs frozenSample picks, each case in all three sets in turn, so a
// run the budget stops early still covers each. Not run yet. One line per run in
// eval/records/nothing-stands-out-ai.jsonl; finished ones are skipped on a re-run, failed ones retried. Stops starting
// runs near the budget. `--plan` calls nothing: it counts the runs and estimates their cost as eval/controls.mjs does.
//
//   node --env-file=PATH/.env eval/nothing-stands-out-ai.mjs NO_FAULT_DOCS_DIR --budget-usd 30 [--per-system 20] [--workers 4]
//   node eval/nothing-stands-out-ai.mjs NO_FAULT_DOCS_DIR --plan [--per-system 20]
import { existsSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { runBudgeted } from './anthropic-chat.mjs';
import { frozenSample } from './app-path.mjs';
import { AI_SAMPLE } from './controls-rule.mjs';
import { estimate, keyOf, runControl } from './controls.mjs';
import { re2Docs } from './re2-docs.mjs';
import { load } from './score.mjs';

const OUT = new URL('./records/nothing-stands-out-ai.jsonl', import.meta.url);
export const PER_SYSTEM = 20;
const SET_OF = { 'no-fault': 'quiet', 'root-hidden': 'hidden', real: 'real' }; // eval/controls.mjs's names, the rule records'

/** Every run: `perSystem` held-out cases per system, each in the three sets in turn. */
export function plan(ids, perSystem = PER_SYSTEM) {
  const design = new Set(frozenSample(ids, AI_SAMPLE));
  return frozenSample(ids.filter((id) => !design.has(id)), perSystem).flatMap((id) => Object.keys(SET_OF).map((control) => ({ control, id })));
}

/** Whether the frozen rule stops each case of each set, from its records. */
export const stops = () => Object.fromEntries(Object.entries(SET_OF).map(([control, set]) => [control,
  new Map(load(`nothing-stands-out-${set}.jsonl`).filter((r) => r.alarm !== null).map((r) => [r.case_id, r.nothing]))]));

/** What the runs whose alarm fires should cost, from what the design sample's runs of each set cost on this path
    (eval/records/controls-ai.jsonl; its outages run untouched are the stability runs). */
export function measuredCost(todo, fired = stops()) {
  const ran = load('controls-ai.jsonl').filter((r) => !r.error && r.alarm !== null);
  const mean = (control) => {
    const costs = ran.filter((r) => r.control === (control === 'real' ? 'stability' : control)).map((r) => r.cost_usd);
    return costs.reduce((a, b) => a + b, 0) / costs.length;
  };
  return todo.filter((t) => fired[t.control].has(t.id)).reduce((usd, t) => usd + mean(t.control), 0);
}

/** One run, as eval/controls.mjs makes it, with whether the rule stops it. */
export async function runCase(task, chat, data, stopped = stops()) {
  const row = await runControl(task, chat, data);
  return row.alarm == null ? row : { ...row, nothing: stopped[task.control].get(task.id) };
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    'budget-usd': { type: 'string' }, 'per-system': { type: 'string', default: String(PER_SYSTEM) }, workers: { type: 'string', default: '4' },
    plan: { type: 'boolean' } } });
  const dir = positionals[0];
  if (!dir) throw new Error('usage: nothing-stands-out-ai.mjs NO_FAULT_DOCS_DIR --budget-usd N, or --plan');
  const truth = load('re2-truth.jsonl');
  const all = plan(truth.map((r) => r.case_id), Number(values['per-system']));
  const quiet = [...new Set(all.filter((t) => t.control === 'no-fault').map((t) => t.id))];
  const data = { docs: re2Docs(), truth: new Map(truth.map((r) => [r.case_id, r.causes])),
    nofault: Object.fromEntries(quiet.map((id) => [id, JSON.parse(readFileSync(`${dir}/${id}.json`, 'utf8'))])) };
  const done = new Set(existsSync(OUT) ? readFileSync(OUT, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => !r.error).map(keyOf) : []);
  const todo = all.filter((t) => !done.has(keyOf(t)));
  if (values.plan) {
    const e = await estimate(todo, data);
    console.log(`${todo.length} runs to go: ${e.skipped} with no alarm (no investigation, no cost) and ${e.runs} investigations.`);
    console.log(`First request about ${e.tokens} tokens here, ${e.theirs} on the 252 recorded runs; they cost $${e.per.haiku.toFixed(4)} a run on Haiku `
      + `alone and $${e.per.handed.toFixed(4)} when handed to Opus. Estimate: $${e.low.toFixed(2)} with hand-overs as on the app path's own outages `
      + `(${Math.round(100 * e.handed)}%), $${e.high.toFixed(2)} if every run is handed over. From what the design sample's runs `
      + `cost on this path, set by set (quiet windows and hidden causes go to Opus more often): $${measuredCost(todo).toFixed(2)}.`);
    return;
  }
  const budget = Number(values['budget-usd']);
  if (!(budget > 0)) throw new Error('usage: nothing-stands-out-ai.mjs NO_FAULT_DOCS_DIR --budget-usd N [--per-system 20] [--workers 4], or --plan');
  const stopped = stops();
  await runBudgeted(todo, (task, chat) => runCase(task, chat, data, stopped), { budget, workers: Number(values.workers), out: OUT });
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
