// Copy the engine's recorded benchmark runs into eval/records, slimmed to what the accuracy figures need: the case,
// its true cause(s), what each method ranked first, and for Sherlog's own runs the verdict and the tool calls (ids,
// arguments, which services each showed abnormal); for RE2 also the alarm tick and the whole z-score and call-graph
// rankings. No telemetry. Run once per new record set:
//
//   node scripts/import-records.mjs <path to the engine repository's runs/>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const RUNS = process.argv[2];
if (!RUNS?.endsWith('/')) throw new Error('Give the path to the engine repository\'s runs/, ending in a slash.');
const OUT = new URL('../eval/records/', import.meta.url).pathname;
const lines = (path) => readFileSync(RUNS + path, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const write = (name, rows) => writeFileSync(OUT + name, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
const testOf = (suite) => new Set(JSON.parse(readFileSync(RUNS + suite + '/split.json', 'utf8')).test);
const tops = (path, ids) => lines(path).filter((r) => ids.has(r.case_id)).map((r) => ({ case_id: r.case_id, top: r.ranks?.[0] ?? null }));

mkdirSync(OUT, { recursive: true });

// RCAEval RE2: one true cause per case
const re2 = testOf('real-benchmark');
write('re2-truth.jsonl', lines('real-benchmark/answers.jsonl').filter((r) => re2.has(r.case_id))
  .map((r) => ({ case_id: r.case_id, causes: [r.service], fault: r.fault })));
write('re2-sherlog.jsonl', lines('real-benchmark/test/auto.jsonl').filter((r) => re2.has(r.case_id)).map((r) => ({
  case_id: r.case_id, top: r.ranks?.[0] ?? null, alarm: r.alarm, answer: r.answer, escalation: r.escalation, route: r.route,
  causes: r.causes.map(({ service, fault_type, confidence, evidence, verified }) => ({ service, fault_type, confidence, evidence, verified })),
  blast: r.blast?.explained ?? null,
  tools: r.tools.map(({ id, name, args, shows }) => ({ id, name, args, shows })), cost_usd: r.cost_usd,
})));
write('re2-no-ai-rule.jsonl', tops('real-benchmark/test/graph.jsonl', re2));
// the engine of record's alarm tick and its two whole no-AI rankings, for the per-case parity tests
const graphRanks = new Map(lines('real-benchmark/test/graph.jsonl').map((r) => [r.case_id, r.ranks]));
write('re2-rankings.jsonl', lines('real-benchmark/test/zscore.jsonl').filter((r) => re2.has(r.case_id))
  .map((r) => ({ case_id: r.case_id, alarm: r.alarm, zscore: r.ranks, graph: graphRanks.get(r.case_id) })));
write('re2-general-agent.jsonl', tops('real-benchmark/test/general-haiku.jsonl', re2));
// the six published methods, re-run with the benchmark's own runner: each one's first suspect, one line per case and
// method (CIRCA ran on systems A and B only; a run that failed on a case ranked nothing, so its top is null)
const BASELINES = ['nsigma', 'mmnsigma', 'baro', 'mmbaro', 'circa', 'e_diagnosis'];
write('re2-baselines.jsonl', BASELINES.flatMap((method) => tops(`real-benchmark/baselines/${method}.jsonl`, re2)
  .map(({ case_id, top }) => ({ case_id, method, top }))));

// OPS-Lite and RCABench: a case can have several root services; a hit on any counts
for (const [suite, dir] of [['ops-lite', 'ops-lite'], ['rcabench', 'rcabench-fse']]) {
  const ids = testOf(dir);
  write(`${suite}-truth.jsonl`, lines(`${dir}/answers.jsonl`).filter((r) => ids.has(r.case_id)).map((r) => ({ case_id: r.case_id, causes: r.services })));
  write(`${suite}-sherlog.jsonl`, lines(`${dir}/test/auto.jsonl`).filter((r) => ids.has(r.case_id))
    .map((r) => ({ case_id: r.case_id, top: r.ranks?.[0] ?? null, answer: r.answer, cost_usd: r.cost_usd })));
  write(`${suite}-general-agent.jsonl`, tops(`${dir}/test/general-haiku.jsonl`, ids));
  write(`${suite}-nsigma.jsonl`, tops(`${dir}/test/nsigma-doc.jsonl`, ids));
}

// DejaVu: a bank (B) and an ISP (A1), every fault; the record holds its truth and the no-AI rule's ranking
for (const [suite, file] of [['dejavu-bank', 'dejavu/B.jsonl'], ['dejavu-isp', 'dejavu/A1.jsonl']]) {
  write(`${suite}.jsonl`, lines(file).map((r) => ({ case_id: r.case_id, causes: [r.truth], top: r.ranks?.[0] ?? null,
    answer: r.answer, rule_top: r.graph?.[0] ?? null })));
}
console.log('records written to', OUT);
