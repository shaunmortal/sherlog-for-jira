// Every accuracy figure the README and docs/ACCURACY.md state, recomputed from the committed records in eval/records (no telemetry, no
// model calls). A case counts as right when the method's first suspect is one of its true causes.
import { existsSync, readFileSync } from 'node:fs';
import { CAREFUL_BAR } from '../src/careful.js';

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
    vsRule: paired(rows, rows.map((r) => ({ case_id: r.case_id, top: rule(r) })), truth),
  };
}

/** What the higher bar of src/careful.js does on the 252 outages on the app's own path: the answers Sherlog gave on its
    own and how many were wrong, and of those the ones the model was at least CAREFUL_BAR sure of (`kept`: what it would
    still answer while careful, the rest going to a person with the first suspect). From metrics with the call graph,
    and with Loki's logs. A filter on the recorded verdicts: no outage was run again. */
export function barFigures(truth = truthOf(folded(load('re2-truth.jsonl')))) {
  const wrong = (rows) => rows.filter((r) => !truth.get(r.case_id).has(r.answer)).length;
  const split = (rows) => {
    const answered = rows.filter((r) => r.answer);
    const kept = answered.filter((r) => r.confidence >= CAREFUL_BAR);
    return { answered: answered.length, wrong: wrong(answered), kept: kept.length, keptWrong: wrong(kept) };
  };
  return { metrics: split(folded(load('re2-app-path.jsonl')).filter((r) => r.graph === true)), logs: split(folded(load('re2-app-path-logs.jsonl'))) };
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

/** The app's path with each case's own logs served by a fake Loki (eval/live.mjs --logs): the same 252 outages as the
    metrics-only runs with the call graph, against those runs and against the no-AI rule on the same cases. */
function appPathLogs(truth) {
  const rows = folded(load('re2-app-path-logs.jsonl'));
  const metrics = folded(load('re2-app-path.jsonl')).filter((r) => r.graph === true);
  const rule = rows.map((r) => ({ case_id: r.case_id, top: fold(r.rule_top) }));
  return { ...appPath(rows, truth), vsMetrics: paired(rows, metrics, truth), vsRule: paired(rows, rule, truth),
    bands: appPathBands(rows, truth), cost: costs(rows), withLines: rows.filter((r) => r.log_lines > 0).length };
}

/** "Nothing stands out" (src/nothing-stands-out.js) on the app's path, no AI: per set, of the cases whose alarm fired,
    how many it stopped, on the 60 its thresholds were chosen on (design), on the rest (held out) and on all; and what
    the stopped runs would have been, from the investigations on record. `ai`, Claude on the quiet windows and hidden
    causes (eval/records/controls-ai.jsonl, the design 60); `app`, Claude on the app's path (re2-app-path.jsonl, the
    design 60); `logs`, the engine of record with logs on all 252 (re2-sherlog.jsonl), and the first look's first
    suspect on the outages it stops. `late`, by how many seconds late the start was stated: of the outages whose
    alarm fired, how many it stopped, and how many of those the no-AI first look had right, of how many it had. */
export function nothingFigures(truth = truthOf(folded(load('re2-truth.jsonl')))) {
  const records = Object.fromEntries(['quiet', 'hidden', 'real', 're3', 'sim'].map((set) => [set, load(`nothing-stands-out-${set}.jsonl`)]));
  const tally = (rows) => {
    const fired = rows.filter((r) => r.alarm !== null);
    return { n: rows.length, fired: fired.length, stopped: fired.filter((r) => r.nothing).length, pct: pct(fired.filter((r) => r.nothing).length, fired.length) };
  };
  const split = (rows) => ({ design: tally(rows.filter((r) => r.design)), heldOut: tally(rows.filter((r) => !r.design)), all: tally(rows) });
  const stopped = (set) => new Set(records[set].filter((r) => r.nothing).map((r) => r.case_id));
  const held = new Set(records.real.filter((r) => !r.design).map((r) => r.case_id));
  const right = (r) => truth.get(r.case_id).has(fold(r.answer));
  /** Of `runs`, those that answered right, answered wrong and handed over, each with how many of them `gone` holds. */
  const outcomes = (runs, gone) => Object.fromEntries(Object.entries({
    right: runs.filter((r) => r.answer && right(r)), wrong: runs.filter((r) => r.answer && !right(r)), handedOver: runs.filter((r) => !r.answer),
  }).map(([k, list]) => [k, [list.filter((r) => gone.has(r.case_id)).length, list.length]]));
  const ai = load('controls-ai.jsonl').filter((r) => !r.error);
  const named = (control, set) => {
    const fired = ai.filter((r) => r.control === control && r.alarm !== null);
    const answered = fired.filter((r) => r.answer);
    const veryLikely = answered.filter((r) => r.confidence >= 0.85);
    const gone = stopped(set);
    const of = (list) => [list.filter((r) => gone.has(r.case_id)).length, list.length];
    return { fired: of(fired), answered: of(answered), veryLikely: of(veryLikely), handedOver: of(fired.filter((r) => !r.answer)) };
  };
  const designed = new Set(records.real.filter((r) => r.design).map((r) => r.case_id));
  const app = folded(load('re2-app-path.jsonl')).filter((r) => designed.has(r.case_id)); // the design 60, as measured then
  const rightAlone = app.filter((r) => r.graph && r.answer && right(r));
  const logs = folded(load('re2-sherlog.jsonl'));
  const firstLook = new Map(load('controls-root-hidden.jsonl').map((r) => [r.case_id, fold(r.visible.rule_top)]));
  const realStopped = [...stopped('real')];
  const late = Object.entries(Object.groupBy(load('nothing-stands-out-late.jsonl').filter((r) => r.alarm !== null), (r) => r.late_s))
    .map(([seconds, fired]) => {
      const found = fired.filter((r) => truth.get(r.case_id).has(fold(r.rule_top)));
      return [seconds, { fired: fired.length, stopped: fired.filter((r) => r.nothing).length,
        firstLookRight: [found.filter((r) => r.nothing).length, found.length] }];
    });
  return {
    quiet: split(records.quiet), hidden: split(records.hidden), real: split(records.real), re3: tally(records.re3), sim: tally(records.sim),
    ai: { quiet: named('no-fault', 'quiet'), hidden: named('root-hidden', 'hidden') },
    app: { graph: outcomes(app.filter((r) => r.graph), stopped('real')), noGraph: outcomes(app.filter((r) => !r.graph), stopped('real')) },
    logs: { all: outcomes(logs, stopped('real')), heldOut: outcomes(logs.filter((r) => held.has(r.case_id)), stopped('real')) },
    firstLookRight: [realStopped.filter((id) => truth.get(id).has(firstLook.get(id))).length, realStopped.length],
    // the input from the verdict it was not given: answering only at 0.85 or more, the right answers alone it would lose
    unsureRight: [rightAlone.filter((r) => r.confidence < 0.85).length, rightAlone.length],
    late: Object.fromEntries(late),
  };
}

/** The no-AI controls (eval/controls-rule.mjs) on the app's path: a window before any fault, and an outage whose
    cause is out of Sherlog's sight. Objected: the blast-radius check found an abnormal service the suspect does not
    explain. */
function controls(truth) {
  const objected = (rows, pick = (r) => r) => rows.filter((r) => pick(r).unexplained.length).length;
  const nofault = load('controls-no-fault.jsonl');
  const fired = nofault.filter((r) => r.alarm !== null);
  const kind = (m) => fired.filter((r) => r.fired.some((x) => x.split(' ')[1] === m)).length;
  const hidden = load('controls-root-hidden.jsonl');
  const hiddenFired = hidden.filter((r) => r.alarm !== null);
  const outages = hidden.filter((r) => r.visible.alarm !== null);
  const right = outages.filter((r) => truth.get(r.case_id).has(fold(r.visible.rule_top)));
  const wrong = outages.filter((r) => !right.includes(r));
  return {
    noFault: {
      n: nofault.length, fired: fired.length, pct: pct(fired.length, nofault.length),
      bySystem: Object.fromEntries(Object.entries(Object.groupBy(nofault, (r) => r.case_id.split('-')[1]))
        .map(([system, rows]) => [system, [rows.filter((r) => r.alarm !== null).length, rows.length]])),
      firedBy: { cpu: kind('cpu'), memory: kind('memory'), latency: kind('latency_ms'), errors: kind('error_rate') },
      oneService: fired.filter((r) => new Set(r.fired.map((x) => x.split(' ')[0])).size === 1).length,
      objected: objected(fired),
    },
    rootHidden: {
      n: hidden.length, fired: hiddenFired.length, wrong: hiddenFired.filter((r) => !truth.get(r.case_id).has(fold(r.rule_top))).length,
      callsHidden: hiddenFired.filter((r) => r.calls_hidden).length, objected: objected(hiddenFired),
      outagesFired: outages.length, right: right.length, rightObjected: objected(right, (r) => r.visible),
      wrongRule: wrong.length, wrongObjected: objected(wrong, (r) => r.visible),
    },
  };
}

export const STABILITY_RUNS = 3;

/** The controls on Claude (eval/controls.mjs), or null while there are no records: on a quiet window and with the
    cause out of sight, how often it named a service on its own (answered) or handed over; and for outages run
    STABILITY_RUNS times, in how many every run gave the same answer (or hand-over), and the same first suspect. */
export function aiControls(rows = existsSync(new URL('controls-ai.jsonl', DIR)) ? load('controls-ai.jsonl') : null,
  truth = truthOf(folded(load('re2-truth.jsonl')))) {
  if (!rows) return null;
  const ok = rows.filter((r) => !r.error);
  const named = (control) => {
    const runs = ok.filter((r) => r.control === control);
    const fired = runs.filter((r) => r.alarm !== null);
    return { n: runs.length, fired: fired.length, answered: fired.filter((r) => r.answer).length, handedOver: fired.filter((r) => !r.answer).length,
      veryLikely: fired.filter((r) => r.answer && r.confidence >= 0.85).length };
  };
  const cases = Object.values(Object.groupBy(ok.filter((r) => r.control === 'stability'), (r) => r.case_id))
    .filter((runs) => runs.length === STABILITY_RUNS);
  const same = (pick) => cases.filter((runs) => new Set(runs.map(pick)).size === 1).length;
  return { noFault: named('no-fault'), rootHidden: named('root-hidden'),
    stability: { cases: cases.length, sameAnswer: same((r) => r.answer), sameTop: same((r) => r.top),
      rightTop: cases.filter((runs) => truth.get(runs[0].case_id)?.has(fold(runs[0].top))).length } };
}

/** The fix check (eval/fixcheck.mjs) on windows whose outage had stopped or had not (unknown ones left out): how
    often it said the outage stopped, how often wrongly (a false clear), how often it said not stopped of one that had
    (a false alarm), and how often it refused to judge, for want of a healthy baseline. Of those it did not clear,
    how often it said the outage's symptoms stopped (never a clear): after a fix, and wrongly. */
export function fixChecks(rows) {
  const judged = rows.filter((r) => r.stopped !== null);
  const notStopped = judged.filter((r) => !r.stopped);
  const stopped = judged.filter((r) => r.stopped);
  return {
    windows: rows.length, unknown: rows.length - judged.length, stopped: stopped.length, notStopped: notStopped.length,
    refused: judged.filter((r) => r.cleared === null).length,
    clears: judged.filter((r) => r.cleared).length,
    falseClears: notStopped.filter((r) => r.cleared).length,
    falseAlarms: stopped.filter((r) => r.cleared === false).length,
    symptomsStopped: stopped.filter((r) => r.cleared === false && r.partly).length,
    falseSymptoms: notStopped.filter((r) => r.cleared === false && r.partly).length,
  };
}

const VERY_LIKELY = 0.85; // src/calibration.js BANDS
const CAPPED = 0.84; // banded "likely"

/** When each signal of the guard on "very likely" fires (docs/very-likely-cap-protocol.md): `s` is a case's last
    minute read (`hurtNow`, its requests_hurt) beside its window's line (eval/very-likely-cap.mjs). With no latency or
    error rate reported none applies; without a call graph every service is an entry point, so FRONT is W. */
const CAP_SIGNALS = {
  L: (s) => s.hurtNow === 0,
  W: (s) => s.hurtNow !== null && !s.hurt.length,
  FRONT: (s, named, graph) => (graph ? s.entries.length > 0 && !s.entries.some((e) => s.hurt.includes(e)) : CAP_SIGNALS.W(s)),
  OWN: (s, named) => !s.silent.includes(named) && !s.hurt.includes(named),
};
export const CAP_VARIANTS = { V1: ['L', 'cap'], V2: ['W', 'cap'], V3: ['L', 'hand'], V4: ['W', 'hand'], V5: ['FRONT', 'cap'], V6: ['OWN', 'cap'] };
// the bar, fixed before any variant was measured: how many of the confident wrong names on the design quiet windows
// it had to change at least, and what share of the right answers alone, design and held out, at most
export const CAP_BAR = { cap: { changes: 7, costs: 0.05 }, hand: { changes: 14, costs: 0.02 } };

/** The guard on "very likely" when no service's latency or error rate is abnormal, pre-registered in
    docs/very-likely-cap-protocol.md and measured with no model call. Per variant, [how many it changes, of how many]:
    a "cap" variant says "likely" at most, so it counts the answers alone said "very likely"; a "hand" variant hands
    over, so it counts the answers alone. On the design quiet windows and hidden causes (controls-ai.jsonl), every
    such answer, all wrong; on real outages the right ones: the design 60 on the app's path, pooled over its three ways
    of reading them (metrics with the call graph, without, with Loki's logs), and the engine of record's runs on the
    192 held out (re2-sherlog.jsonl). Also how often L fires on quiet windows whose alarm fired, the faults of the
    outages it fires on, and the calibration bands with V1 applied: on the app's path (src/calibration.js
    METRICS_ONLY) and the engine of record's (BANDS). */
export function capFigures(truth = truthOf(folded(load('re2-truth.jsonl')))) {
  const windows = new Map(load('very-likely-cap.jsonl').map((r) => [`${r.set}|${r.case_id}`, r]));
  const minutes = new Map(['quiet', 'hidden', 'real'].flatMap((set) => load(`nothing-stands-out-${set}.jsonl`).map((r) => [`${set}|${r.case_id}`, r])));
  const fires = (variant, set, r, graph = true) => {
    const s = { ...windows.get(`${set}|${r.case_id}`), hurtNow: minutes.get(`${set}|${r.case_id}`).requests_hurt };
    return CAP_SIGNALS[CAP_VARIANTS[variant][0]](s, r.answer, graph);
  };
  const right = (r) => truth.get(r.case_id).has(fold(r.answer));
  const tally = (variant, set, runs, graph) => {
    const of = runs.filter((r) => r.answer && (CAP_VARIANTS[variant][1] === 'hand' || r.confidence >= VERY_LIKELY));
    return [of.filter((r) => fires(variant, set, r, graph)).length, of.length];
  };
  const ai = load('controls-ai.jsonl').filter((r) => !r.error && r.alarm !== null);
  // the design 60 the protocol named (the app path's first 20 a system); its held-out set is the engine of record's
  const design = new Set(load('nothing-stands-out-real.jsonl').filter((r) => r.design).map((r) => r.case_id));
  const app = load('re2-app-path.jsonl').filter((r) => design.has(r.case_id));
  const ways = { graph: app.filter((r) => r.graph), noGraph: app.filter((r) => !r.graph),
    logs: load('re2-app-path-logs.jsonl').filter((r) => design.has(r.case_id)) };
  const held = load('re2-sherlog.jsonl').filter((r) => !design.has(r.case_id)).map((r) => ({ ...r, confidence: r.causes[0]?.confidence }));
  const variants = Object.fromEntries(Object.keys(CAP_VARIANTS).map((v) => {
    const byWay = Object.fromEntries(Object.entries(ways).map(([way, runs]) => [way, tally(v, 'real', runs.filter(right), way !== 'noGraph')]));
    return [v, { quiet: tally(v, 'quiet', ai.filter((r) => r.control === 'no-fault')), hidden: tally(v, 'hidden', ai.filter((r) => r.control === 'root-hidden')),
      byWay, design: Object.values(byWay).reduce(([k, n], [a, b]) => [k + a, n + b], [0, 0]), heldOut: tally(v, 'real', held.filter(right)) }];
  }));
  const quiet = load('nothing-stands-out-quiet.jsonl').filter((r) => r.alarm !== null);
  const quietFires = (rows) => [rows.filter((r) => r.requests_hurt === 0).length, rows.length];
  const faults = new Map(load('re2-truth.jsonl').map((r) => [r.case_id, r.fault]));
  const outages = load('nothing-stands-out-real.jsonl').filter((r) => r.alarm !== null && r.requests_hurt === 0);
  const capped = (r, confidence) => (confidence >= VERY_LIKELY && fires('V1', 'real', r) ? CAPPED : confidence);
  const engine = folded(load('re2-sherlog.jsonl')).map((r) => ({ ...r, causes: r.causes.map((c, i) => (i ? c : { ...c, confidence: capped(r, c.confidence) })) }));
  return { variants, quietFires: { design: quietFires(quiet.filter((r) => r.design)), heldOut: quietFires(quiet.filter((r) => !r.design)) },
    outageFires: { n: outages.length, faults: Object.fromEntries(Object.entries(Object.groupBy(outages, (r) => faults.get(r.case_id))).map(([f, rows]) => [f, rows.length])) },
    bands: { metricsOnly: appPathBands(folded(app).map((r) => ({ ...r, confidence: r.confidence == null ? null : capped(r, r.confidence) })), truth),
      all: bands(engine, truth) } };
}

/** Where a verdict says it is outside its measured record (src/calibration.js OUTSIDE_RECORD), measured with no model
    call: a run whose last minute read shows no service's latency or error rate abnormal, the guard's signal L
    (requests_hurt 0 in nothing-stands-out-*.jsonl, which the app computes as src/nothing-stands-out.js
    quietLastMinute). On the 252 outages, each way the app's path read them (metrics with the call graph, without, with
    Loki's logs): on how many runs it shows, and of those how many answered right alone, wrong alone, or handed over.
    On the quiet windows and hidden causes Claude ran (controls-ai.jsonl, alarm fired), [shown, of] of the windows, of
    the services named alone (each wrong) and of those said "very likely". */
export function outsideFigures(truth = truthOf(folded(load('re2-truth.jsonl')))) {
  const shownOn = (set) => new Set(load(`nothing-stands-out-${set}.jsonl`).filter((r) => r.requests_hurt === 0).map((r) => r.case_id));
  const real = shownOn('real');
  const right = (r) => truth.get(r.case_id).has(fold(r.answer));
  const way = (runs) => {
    const shown = runs.filter((r) => real.has(r.case_id));
    return { n: runs.length, shown: shown.length, rightAlone: shown.filter((r) => r.answer && right(r)).length,
      wrongAlone: shown.filter((r) => r.answer && !right(r)).length, handedOver: shown.filter((r) => !r.answer).length };
  };
  const ai = load('controls-ai.jsonl').filter((r) => !r.error && r.alarm !== null);
  const control = (name, set) => {
    const shown = shownOn(set);
    const of = (runs) => [runs.filter((r) => shown.has(r.case_id)).length, runs.length];
    const fired = ai.filter((r) => r.control === name);
    const named = fired.filter((r) => r.answer);
    return { fired: of(fired), named: of(named), veryLikely: of(named.filter((r) => r.confidence >= VERY_LIKELY)) };
  };
  const app = load('re2-app-path.jsonl');
  return { real: { graph: way(app.filter((r) => r.graph)), noGraph: way(app.filter((r) => !r.graph)), logs: way(load('re2-app-path-logs.jsonl')) },
    quiet: control('no-fault', 'quiet'), hidden: control('root-hidden', 'hidden') };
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
      // the six published methods, re-run with the benchmark's own runner, each over the cases it ran
      baselines: Object.fromEntries(Object.entries(Object.groupBy(folded(load('re2-baselines.jsonl')), (r) => r.method))
        .map(([method, rows]) => [method, ac1(rows, re2)])),
      bands: bands(sherlog, re2),
      cost: costs(load('re2-sherlog.jsonl')),
      appPath: Object.fromEntries([['graph', true], ['noGraph', false]].map(([k, g]) =>
        [k, appPath(folded(load('re2-app-path.jsonl')).filter((r) => r.graph === g), re2)])),
      appPathBands: appPathBands(folded(load('re2-app-path.jsonl')), re2),
      appPathLogs: appPathLogs(re2),
      // runs that failed with no answer, set aside by eval/live.mjs and run again (never scored)
      appPathFailed: { metrics: load('re2-app-path-failed.jsonl').length, logs: load('re2-app-path-logs-failed.jsonl').length },
      controls: controls(re2),
      controlsAi: aiControls(),
      nothingStandsOut: nothingFigures(re2),
      outsideRecord: outsideFigures(re2),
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
    fixcheck: Object.fromEntries(['re2', 'lab', 'demo'].map((source) => [source, fixChecks(load(`fixcheck-${source}.jsonl`))])),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(JSON.stringify(figures(), null, 2));
