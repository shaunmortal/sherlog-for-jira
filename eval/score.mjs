// Every accuracy figure the README states, recomputed from the committed records in eval/records (no telemetry, no
// model calls). A case counts as right when the method's first suspect is one of its true causes.
import { readFileSync } from 'node:fs';

const DIR = new URL('./records/', import.meta.url);
export const load = (name) => readFileSync(new URL(name, DIR), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const truthOf = (rows) => new Map(rows.map((r) => [r.case_id, new Set(r.causes)]));
/** RCAEval's own evaluator folds a name before comparing it: lower case, before any `_`, without `-db`. */
export const fold = (name) => (name == null ? name : String(name).toLowerCase().split('_')[0].replace('-db', ''));
const folded = (rows) => rows.map((r) => ({ ...r, top: fold(r.top), answer: fold(r.answer),
  causes: r.causes?.map((c) => (typeof c === 'string' ? fold(c) : { ...c, service: fold(c.service) })) }));
const pct = (k, n) => Math.round(1000 * k / n) / 10;

/** How many of `records` (with `top`, or a `pick` of it) named a true cause first. */
export function ac1(records, truth, pick = (r) => r.top) {
  const right = records.filter((r) => truth.get(r.case_id)?.has(pick(r))).length;
  return { right, n: records.length, pct: pct(right, records.length) };
}

/** Exact two-sided McNemar test on the cases both methods ran: where only A, and where only B, was right. */
export function paired(a, b, truth) {
  const bOf = new Map(b.map((r) => [r.case_id, r.top]));
  let onlyA = 0;
  let onlyB = 0;
  for (const r of a) {
    if (!bOf.has(r.case_id)) continue;
    const t = truth.get(r.case_id);
    const ra = t.has(r.top);
    const rb = t.has(bOf.get(r.case_id));
    if (ra && !rb) onlyA += 1;
    if (rb && !ra) onlyB += 1;
  }
  const n = onlyA + onlyB;
  let tail = 0;
  let c = 1; // C(n, i), built up step by step
  for (let i = 0; i <= Math.min(onlyA, onlyB); i += 1) {
    tail += c;
    c = c * (n - i) / (i + 1);
  }
  return { onlyA, onlyB, p: Math.min(1, 2 * tail / 2 ** n) };
}

/** First-suspect accuracy by how sure the model said it was, in the bands src/calibration.js shows. */
export function bands(records, truth) {
  const out = { high: [0, 0], mid: [0, 0], low: [0, 0] };
  for (const r of records) {
    const top = r.causes[0];
    if (!top) continue;
    const band = top.confidence >= 0.85 ? 'high' : top.confidence >= 0.8 ? 'mid' : 'low';
    out[band][1] += 1;
    if (truth.get(r.case_id).has(top.service)) out[band][0] += 1;
  }
  return out;
}

/** The app's own monitoring path (eval/live.mjs): metrics only, with the call graph and without. */
function appPath(rows, truth) {
  const rule = (r) => fold(r.rule_top);
  const answered = rows.filter((r) => r.answer);
  return {
    sherlog: ac1(rows, truth),
    noAiRule: ac1(rows, truth, rule),
    answered: answered.length,
    rightWhenAnswered: answered.filter((r) => truth.get(r.case_id).has(r.answer)).length,
    ruleWhenAnswered: ac1(answered, truth, rule).right,
    wrongAlone: answered.filter((r) => !truth.get(r.case_id).has(r.answer)).length,
    ruleWrong: rows.length - ac1(rows, truth, rule).right,
  };
}

/** What each run cost at the models' list prices (USD), as the engine of record metered it. */
function costs(rows) {
  const c = rows.map((r) => r.cost_usd).sort((x, y) => x - y);
  const at = (q) => c[Math.floor(q * (c.length - 1))];
  return { n: c.length, median: at(0.5), p90: at(0.9), max: c.at(-1), mean: c.reduce((x, y) => x + y, 0) / c.length };
}

/** The calibration bands on that path, over both conditions: the first suspect the verdict shows, by how sure. */
function appPathBands(rows, truth) {
  return bands(rows.map((r) => ({ case_id: r.case_id, causes: r.confidence == null ? [] : [{ service: r.top, confidence: r.confidence }] })), truth);
}

export function figures() {
  const re2 = truthOf(folded(load('re2-truth.jsonl')));
  const sherlog = folded(load('re2-sherlog.jsonl'));
  const answered = sherlog.filter((r) => r.answer);
  const ops = truthOf(load('ops-lite-truth.jsonl'));
  const rca = truthOf(load('rcabench-truth.jsonl'));
  const own = (rows) => new Map(rows.map((r) => [r.case_id, new Set(r.causes)]));
  const bank = load('dejavu-bank.jsonl');
  const isp = load('dejavu-isp.jsonl');
  return {
    re2: {
      sherlog: ac1(sherlog, re2),
      answered: answered.length,
      rightWhenAnswered: answered.filter((r) => re2.get(r.case_id).has(r.answer)).length,
      noAiRule: ac1(folded(load('re2-no-ai-rule.jsonl')), re2),
      generalAgent: ac1(folded(load('re2-general-agent.jsonl')), re2),
      vsGeneralAgent: paired(sherlog, folded(load('re2-general-agent.jsonl')), re2),
      bands: bands(sherlog, re2),
      cost: costs(load('re2-sherlog.jsonl')),
      appPath: Object.fromEntries([['graph', true], ['noGraph', false]].map(([k, g]) =>
        [k, appPath(folded(load('re2-app-path.jsonl')).filter((r) => r.graph === g), re2)])),
      appPathBands: appPathBands(folded(load('re2-app-path.jsonl')), re2),
    },
    opsLite: {
      sherlog: ac1(load('ops-lite-sherlog.jsonl'), ops),
      generalAgent: ac1(load('ops-lite-general-agent.jsonl'), ops),
      nsigma: ac1(load('ops-lite-nsigma.jsonl'), ops),
      vsGeneralAgent: paired(load('ops-lite-sherlog.jsonl'), load('ops-lite-general-agent.jsonl'), ops),
    },
    rcabench: {
      sherlog: ac1(load('rcabench-sherlog.jsonl'), rca),
      generalAgent: ac1(load('rcabench-general-agent.jsonl'), rca),
      nsigma: ac1(load('rcabench-nsigma.jsonl'), rca),
    },
    bank: { sherlog: ac1(bank, own(bank)), noAiRule: ac1(bank, own(bank), (r) => r.rule_top) },
    isp: { sherlog: ac1(isp, own(isp)), noAiRule: ac1(isp, own(isp), (r) => r.rule_top) },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(figures(), null, 2));
