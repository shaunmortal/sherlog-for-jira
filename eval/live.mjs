// The live eval of this app's own monitoring path: RCAEval RE2 test cases served by a fake Prometheus store, read by
// the app's fetchDocument (four metrics, no logs), investigated by the app's engine on Claude through the Anthropic
// API (eval/anthropic-chat.mjs), with the case's call graph and without. One line per case and condition in
// eval/records/re2-app-path.jsonl; finished ones are skipped on a re-run. Stops starting cases near the budget.
//
//   node --env-file=PATH/.env eval/live.mjs RE2_DOCS_DIR --budget-usd 8 [--per-system 30] [--workers 4]
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { readDoc, zscoreRanking } from '../src/engine/incident.js';
import { graphRanking } from '../src/engine/checks.js';
import { fetchDocument } from '../src/engine/prometheus.js';
import { investigateAuto, patient } from '../src/engine/agent.js';
import Anthropic from '@anthropic-ai/sdk';
import { meteredChat } from './anthropic-chat.mjs';
import { load } from './score.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  'budget-usd': { type: 'string' }, 'per-system': { type: 'string', default: '30' }, workers: { type: 'string', default: '4' } } });
const DOCS = positionals[0];
const BUDGET = Number(values['budget-usd']);
const RESERVE = 0.25; // dollars kept back per case in flight
if (!DOCS || !(BUDGET > 0)) throw new Error('usage: live.mjs RE2_DOCS_DIR --budget-usd N');
const OUT = new URL('./records/re2-app-path.jsonl', import.meta.url);
const END = 1_765_000_000;
const FROM = { latency_ms: ['latency_ms', 1], error_rate: ['error_rate', 1], cpu_pct: ['cpu', 1], memory_mb: ['mem', 1 / 1048576] };

/** A Prometheus query_range endpoint over one case: one series per service that reports the metric. */
const storeOf = (doc) => async (url) => {
  const p = new URL(url).searchParams;
  const [m, k] = FROM[p.get('query')];
  const at = (i) => END - (119 - i) * 5;
  const result = Object.entries(doc.series).filter(([, ms]) => m in ms).map(([service, ms]) => {
    const v = ms[m].map((x) => x * k);
    const points = [[at(-1), v[0]], ...v.map((x, i) => [at(i), x]), [at(120), v[119]]];
    return { metric: { service }, values: points.filter(([t]) => Number(p.get('start')) <= t && t <= Number(p.get('end'))).map(([t, x]) => [t, String(x)]) };
  });
  return { status: 'success', data: { resultType: 'matrix', result } };
};

// the frozen sample: per system, the cases whose ids hash lowest
const hash = (id) => createHash('sha256').update(id).digest('hex');
const ids = load('re2-truth.jsonl').map((r) => r.case_id);
const bySystem = Object.groupBy(ids, (id) => id.split('-')[1]);
const perSystem = Object.values(bySystem).map((list) => [...list].sort((a, b) => (hash(a) < hash(b) ? -1 : 1)).slice(0, Number(values['per-system'])));
// systems taken in turn, so a run the budget stops early is still balanced across them
const sample = perSystem[0].flatMap((_, i) => perSystem.map((list) => list[i])).filter(Boolean);
const doneKeys = existsSync(OUT) ? readFileSync(OUT, 'utf8').trim().split('\n').filter(Boolean).map((l) => {
  const r = JSON.parse(l);
  return `${r.case_id}|${r.graph}`;
}) : [];
const done = new Set(doneKeys);
const todo = sample.flatMap((id) => [true, false].map((graph) => ({ id, graph }))).filter((t) => !done.has(`${t.id}|${t.graph}`));

// one meter per case on a shared client, so a case's cost is its own calls even with workers running side by side
const client = new Anthropic();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let spentBefore = 0; // dollars of finished cases
const meters = new Set(); // cases in flight
const spent = () => spentBefore + [...meters].reduce((a, m) => a + m.spent(), 0);
const queries = Object.fromEntries(Object.keys(FROM).map((q) => [q, q]));
let inFlight = 0;
let finished = 0;

async function one({ id, graph }) {
  const doc = JSON.parse(readFileSync(`${DOCS}/${id}.json`, 'utf8'));
  const meter = meteredChat(client);
  meters.add(meter);
  const chat = patient(meter.chat, sleep);
  const row = { case_id: id, graph };
  try {
    const inc = readDoc(await fetchDocument({ url: 'https://prom.example', queries, ...(graph ? { calls: doc.calls } : {}) }, END, storeOf(doc)));
    row.zscore_top = zscoreRanking(inc)[0] ?? null;
    row.rule_top = graphRanking(inc)[0] ?? null;
    const verdict = (await investigateAuto(inc, chat)).find((e) => e.type === 'verdict');
    Object.assign(row, { top: verdict.causes.filter((c) => c.verified)[0]?.service ?? null, answer: verdict.answer ?? null,
      escalation: verdict.escalation ?? null, confidence: verdict.causes[0]?.confidence ?? null, route: verdict.route });
  } catch (err) {
    row.error = err.message;
  }
  meters.delete(meter);
  spentBefore += meter.spent();
  row.cost_usd = Math.round(meter.spent() * 1e6) / 1e6;
  appendFileSync(OUT, JSON.stringify(row) + '\n');
  finished += 1;
  console.log(`${finished}/${todo.length} ${id} graph=${graph} top=${row.top} answer=${row.answer} $${row.cost_usd} (total $${spent().toFixed(2)})`);
}

const queue = [...todo];
await Promise.all(Array.from({ length: Number(values.workers) }, async () => {
  while (queue.length && spent() + (inFlight + 1) * RESERVE <= BUDGET) {
    const next = queue.shift();
    inFlight += 1;
    await one(next);
    inFlight -= 1;
  }
}));
console.log(`done: ${finished} runs, $${spent().toFixed(2)}; ${queue.length} not started`);
