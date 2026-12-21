// Every accuracy figure in the README and the docs it sends readers to, and the calibration the verdicts quote,
// recomputed from the committed records in eval/records: if a figure drifts from its records, this fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CAP_BAR, CAP_VARIANTS, barFigures, capFigures, figures, load, outsideFigures, STABILITY_RUNS } from '../eval/score.mjs';
import { BANDS, METRICS_ONLY, OUTSIDE_RECORD, QUIET_WINDOWS } from '../src/calibration.js';
import { MEASURED } from '../src/nothing-stands-out.js';
import { measuredCost, plan as aiPlan } from '../eval/nothing-stands-out-ai.mjs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const normalised = (text) => text.replace(/\s+/g, ' ');
// the README is the first screen; the figures behind it moved to these docs, and are held to the records the same way
const DOCS = ['README.md', 'docs/ACCURACY.md', 'docs/JUDGE_GUIDE.md', 'docs/ARCHITECTURE.md'];
const readmeOnly = normalised(read('README.md'));
const readme = DOCS.map((path) => normalised(read(path))).join(' ');
const f = figures();
const says = (text) => assert.ok(readme.includes(text), `the README or its docs should say "${text}"`);
const readmeSays = (text) => assert.ok(readmeOnly.includes(text), `README.md itself should say "${text}"`);
const README_MAX_LINES = 300;

test('the README accuracy table is what the records give', () => {
  says(`| **${f.re2.sherlog.pct}%** |`);
  says(`Sherlog's own no-AI rule, same inputs: ${f.re2.noAiRule.pct}%`);
  says(`| **${f.opsLite.sherlog.pct}%** |`);
  says(`n-sigma on the same inputs: ${f.opsLite.nsigma.pct}%`);
  says(`| **${f.rcabench.sherlog.pct}%** |`);
  says(`n-sigma on the same inputs: ${f.rcabench.nsigma.pct}%`);
  says(`| **${f.bank.sherlog.pct}%** | No-AI rule ${f.bank.noAiRule.pct}%`);
  says(`| **${f.isp.sherlog.pct}%** | No-AI rule ${f.isp.noAiRule.pct}%`);
  assert.equal(f.re2.sherlog.n, 252);
  assert.equal(f.opsLite.sherlog.n, 261);
  assert.equal(f.rcabench.sherlog.n, 152);
});

// the six published methods re-run on RE2, as the README names them
const BASELINES = { nsigma: 'n-sigma', mmnsigma: 'multi-source n-sigma', baro: 'BARO', mmbaro: 'multi-source BARO',
  circa: 'CIRCA', e_diagnosis: 'epsilon-Diagnosis' };

test('the README comparison on RE2 names the best of the six published methods, as their records give', () => {
  const b = f.re2.baselines;
  assert.deepEqual(Object.keys(b).sort(), Object.keys(BASELINES).sort());
  for (const [method, { n }] of Object.entries(b)) assert.equal(n, method === 'circa' ? 168 : 252, method);
  const [first, second] = Object.entries(b).sort(([, x], [, y]) => y.right / y.n - x.right / x.n);
  says(`Best of six published methods we re-ran on the same cases (CIRCA on ${b.circa.n} of them): `
    + `${BASELINES[first[0]]} ${first[1].pct.toFixed(1)}%, then ${BASELINES[second[0]]} ${second[1].pct.toFixed(1)}%.`);
  says(`n-sigma ${b.nsigma.pct.toFixed(1)}%`);
});

test('the README claims about answers, hand-overs and the general agent are what the records give', () => {
  says(`it answered ${f.re2.answered}, and ${f.re2.rightWhenAnswered} were right`);
  says(`handed the other ${f.re2.sherlog.n - f.re2.answered} to a person`);
  says(`scored ${f.re2.generalAgent.pct}% on the 252 outages`);
  const { onlyA, onlyB, p } = f.re2.vsGeneralAgent;
  says(`wrong ${onlyA} times, and the reverse ${onlyB} times (p = ${p.toFixed(4)})`);
});

test('the calibration the verdicts quote is what the records give', () => {
  const { high, mid, low } = f.re2.bands;
  assert.deepEqual(BANDS.map((b) => [b.right, b.of]), [high, mid, low]);
  const app = f.re2.appPathBands;
  assert.deepEqual(METRICS_ONLY.map((b) => [b.right, b.of]), [app.high, app.mid, app.low]);
});

test('the README figures for the app\'s own monitoring path are what its records give', () => {
  const { graph, noGraph } = f.re2.appPath;
  assert.equal(graph.sherlog.n, 252);
  assert.equal(noGraph.sherlog.n, 252);
  const p = (x) => (x < 0.001 ? x.toFixed(4) : x.toFixed(3)).replace(/0+$/, '');
  says(`With the call graph Sherlog named the cause first in ${graph.sherlog.pct}% (the no-AI rule ${graph.noAiRule.pct}%), and without it ${noGraph.sherlog.pct}% (the rule ${noGraph.noAiRule.pct}%).`);
  says(`Case by case against the rule, ${graph.vsRule.onlyA} to ${graph.vsRule.onlyB} with the call graph (p = ${p(graph.vsRule.p)}, so not shown beyond chance) and ${noGraph.vsRule.onlyA} to ${noGraph.vsRule.onlyB} without (p = ${p(noGraph.vsRule.p)})`);
  assert.ok(graph.vsRule.p > 0.05 && noGraph.vsRule.p < 0.05, 'the README says which is beyond chance');
  says(`Sherlog named a wrong service on its own ${graph.wrongAlone} times in ${graph.sherlog.n} with the call graph, and ${noGraph.wrongAlone} without; the rule, which always names one, was wrong ${graph.ruleWrong} and ${noGraph.ruleWrong} times.`);
  says(`With the call graph it answered ${graph.answered} on its own and ${graph.rightWhenAnswered} were right (the rule was right on ${graph.ruleWhenAnswered} of those ${graph.answered}); without, it answered ${noGraph.answered} and ${noGraph.rightWhenAnswered} were right (the rule ${noGraph.ruleWhenAnswered})`);
  const { high, mid } = f.re2.appPathBands;
  says(`right ${high[0]} times in ${high[1]} at "very likely" and ${mid[0]} in ${mid[1]} at "likely"`);
  // the higher bar after a wrong answer (src/careful.js): what it would have kept, from the same records
  const { metrics: m, logs: l } = barFigures();
  assert.deepEqual([m.answered, m.wrong], [graph.answered, graph.wrongAlone]);
  says(`Sherlog answered ${m.answered} on its own and ${m.wrong} were wrong; the model was at least 85% sure of ${m.kept} of those, and ${m.keptWrong} was wrong.`);
  says(`kept ${m.wrong - m.keptWrong} of the ${m.wrong} wrong answers from being given alone, and sent ${m.answered - m.kept} more incidents to a person, `
    + `${m.answered - m.kept - (m.wrong - m.keptWrong)} of them with the right first suspect`);
  says(`With Loki's logs: ${l.answered} answered and ${l.wrong} wrong, against ${l.kept} and ${l.keptWrong}.`);
});

test("the README figures for the app's path with Loki's logs are what its records give", () => {
  const l = f.re2.appPathLogs;
  assert.equal(l.sherlog.n, 252);
  assert.deepEqual(load('re2-app-path-logs.jsonl').map((r) => r.case_id).sort(),
    load('re2-app-path.jsonl').filter((r) => r.graph === true).map((r) => r.case_id).sort(), 'the same 252 outages');
  const p = (x) => x.toFixed(4).replace(/0+$/, '');
  says(`Sherlog named the cause first in ${l.sherlog.pct}% (${l.sherlog.right} of ${l.sherlog.n}), against the no-AI rule's ${l.noAiRule.pct}%: right where the rule was wrong ${l.vsRule.onlyA} times, and the reverse ${l.vsRule.onlyB} (exact McNemar, p = ${p(l.vsRule.p)}).`);
  says(`Against the same runs from metrics alone, logs made it right ${l.vsMetrics.onlyA} more times and wrong none (p = ${p(l.vsMetrics.p)}, so not shown beyond chance).`);
  assert.equal(l.vsMetrics.onlyB, 0);
  assert.ok(l.vsMetrics.p > 0.05 && l.vsRule.p < 0.05);
  says(`It answered ${l.answered} on its own and ${l.rightWhenAnswered} were right (the rule was right on ${l.ruleWhenAnswered} of those ${l.answered}): a wrong service on its own ${l.wrongAlone} times in 252, the rule ${l.ruleWrong}.`);
  const { high, mid, low } = l.bands;
  says(`right ${high[0]} times in ${high[1]} at "very likely", ${mid[0]} in ${mid[1]} at "likely" and ${low[0]} in ${low[1]} below`);
  says(`Logs came back for ${l.withLines} of the 252, and the runs cost a mean $${l.cost.mean.toFixed(3)} each.`);
});

test('the README says how many runs failed with no answer, and that they were run again rather than scored', () => {
  const { metrics, logs } = f.re2.appPathFailed;
  says(`${metrics} runs from metrics alone and ${logs} with logs failed with no answer`);
});

test('the README says where the hand-overs came from, as the records do', () => {
  const handed = load('re2-sherlog.jsonl').filter((r) => r.escalation);
  const confidence = handed.filter((r) => /^confidence \d+% is below 80%/.test(r.escalation)).length;
  says(`Of the ${handed.length} hand-overs on the 252 outages, ${confidence} came from the confidence rule and ${handed.length - confidence} from the citation check`);
});

test('the cost per investigation the README quotes is what the records metered', () => {
  const { median, mean, p90, max, n } = f.re2.cost;
  assert.equal(n, 252);
  const usd = (x, digits) => `$${x.toFixed(digits)}`;
  says(`a median ${usd(median, 4)} and a mean ${usd(mean, 3)}. One in ten cost more than ${usd(p90, 2)}`);
  says(`the most was ${usd(max, 2)}`);
  says(`100 investigations a month use ${usd(mean * 100, 2)} of model calls`);
});

test("the README's comparison on the same outages quotes only figures the records give", () => {
  const { sherlog, generalAgent, noAiRule, baselines, vsGeneralAgent: vs } = f.re2;
  const best = Math.max(...Object.values(baselines).map((b) => b.pct));
  assert.equal(Object.keys(baselines).length, 6);
  readmeSays(`| **Sherlog** | **${sherlog.pct}%** |`);
  readmeSays(`with a code sandbox and the same telemetry | ${generalAgent.pct}% |`);
  readmeSays(`| Sherlog's own no-AI rule | ${noAiRule.pct}% |`);
  readmeSays(`| Best of six published methods, re-run on these cases (CIRCA on ${baselines.circa.n} of them) | ${best.toFixed(1)}% |`);
  readmeSays(`Sherlog was right where the plain agent was wrong ${vs.onlyA} times, and the reverse ${vs.onlyB} times (p = ${vs.p.toFixed(4)})`);
});

test('README.md itself states the headline figures, as the records give them, on one short page', () => {
  const { graph } = f.re2.appPath;
  const l = f.re2.appPathLogs;
  const { re2, lab, demo } = f.fixcheck;
  readmeSays(`by the engine of record, with logs | **${f.re2.sherlog.pct}%** | ${f.re2.noAiRule.pct}% |`);
  readmeSays(`as this app reads your monitoring: metrics and the call graph | **${graph.sherlog.pct}%** | ${graph.noAiRule.pct}% |`);
  readmeSays(`| The same, with Loki's logs | **${l.sherlog.pct}%** | ${l.noAiRule.pct}% |`);
  readmeSays(`a wrong service named on its own (the rest went to a person) | **${graph.wrongAlone} of ${graph.sherlog.n}** | ${graph.ruleWrong} of ${graph.sherlog.n} |`);
  assert.equal(re2.falseClears + lab.falseClears + demo.falseClears, 0, 'the README says it never said stopped when the outage had not');
  readmeSays(`on real windows (RE2 and real rollbacks) | **0 of ${re2.notStopped + lab.notStopped}** |`);
  const lines = read('README.md').split('\n').length;
  assert.ok(lines <= README_MAX_LINES, `README.md is ${lines} lines: keep it within ${README_MAX_LINES} and move depth to docs/`);
});

test('the README figures for the controls with nothing to find are what their records give', () => {
  const { noFault: q, rootHidden: h } = f.re2.controls;
  assert.equal(q.n, 252);
  assert.equal(h.n, 252);
  const [ob, ss, tt] = ['ob', 'ss', 'tt'].map((s) => q.bySystem[s]);
  says(`Sherlog's alarm fired on ${q.fired} of the ${q.n} (${q.pct}%): ${ob[0]} of ${ob[1]}, ${ss[0]} of ${ss[1]} and ${tt[0]} of ${tt[1]} on the three systems, against all ${h.outagesFired} of the outages`);
  assert.equal(h.outagesFired, h.n, 'the alarm fires on every outage');
  says(`In ${q.oneService} of the ${q.fired} a single service set it off; the readings were CPU in ${q.firedBy.cpu}, memory in ${q.firedBy.memory}, latency in ${q.firedBy.latency} and error rate in ${q.firedBy.errors}`);
  says(`The blast-radius check objected in ${q.objected} of the ${q.fired}:`);
  assert.equal(h.wrong, h.fired, 'with the cause hidden, every service named is wrong');
  says(`The alarm still fired on ${h.fired}, and the no-AI rule named a wrong service on all ${h.wrong}; on ${h.callsHidden} that service calls the hidden cause directly`);
  says(`The blast-radius check objected in ${h.objected} of the ${h.fired}; in the rest the wrong service explained every abnormal service`);
  says(`With the cause in view it objects to ${h.wrongObjected} of the rule's ${h.wrongRule} wrong answers, and to ${h.rightObjected} of its ${h.right} right ones`);
});

test('the README states AI figures for those controls only once eval/controls.mjs has recorded them', () => {
  const ai = f.re2.controlsAi;
  const pending = 'Not measured yet: what Claude does with these.';
  if (ai === null) {
    says(pending);
    return;
  }
  assert.ok(!readme.includes(pending), 'the README should no longer say the AI controls are not measured');
  const { noFault: q, rootHidden: h, stability: s } = ai;
  says(`On the ${q.fired} quiet windows where the alarm fired, Claude named a service on its own ${q.answered} times and handed over ${q.handedOver}`);
  says(`With the cause out of sight, on the ${h.fired} outages where the alarm fired, it named a (wrong) service on its own ${h.answered} times and handed over ${h.handedOver}`);
  says(`Investigated ${STABILITY_RUNS} times each, ${s.sameAnswer} of ${s.cases} outages got the same answer (or hand-over) every time, and ${s.sameTop} the same first suspect (right in ${s.rightTop})`);
  assert.equal(q.veryLikely, h.veryLikely, 'the README says "13 of each"');
  says(`${q.veryLikely} of each were said "very likely"`);
});

test('the README figures for the fix check are what its records give', () => {
  const { re2, lab, demo } = f.fixcheck;
  for (const s of [re2, lab, demo]) assert.equal(s.refused, 0, 'the README says the check judged every window');
  says(`| RCAEval RE2, real recordings, nothing fixed: each outage 3 minutes on | **${re2.falseClears} of ${re2.notStopped}** | none recorded |`);
  says(`| A real running system: real rollbacks of a wrong service, and of the culprit | **${lab.falseClears} of ${lab.notStopped}** | ${lab.falseAlarms} of ${lab.stopped} |`);
  says(`| Sherlog's demo store, simulated: each outage rolled back at each service | ${demo.falseClears} of ${demo.notStopped} | ${demo.falseAlarms} of ${demo.stopped} |`);
  const rows = load('fixcheck-re2.jsonl');
  const early = rows.filter((r) => r.fault_z === null).length;
  const own = rows.filter((r) => r.stopped === false && r.still_abnormal.some((x) => x.split(' ')[0] === r.fault.split(' ')[0])).length;
  says(`still on in ${re2.notStopped} of the ${re2.windows}; in ${re2.unknown - early} it was not 3 standard deviations up in the minute judged, and ${early} recordings ended early`);
  says(`It said stopped on ${re2.falseClears} of the ${re2.notStopped}, and in ${own} the cause's own readings were among those still abnormal`);
  const fixes = load('fixcheck-lab.jsonl').filter((r) => r.stopped);
  const missed = (list) => list.filter((r) => r.cleared === false);
  const hard = fixes.filter((r) => r.decoy);
  const normal = fixes.filter((r) => !r.decoy);
  assert.ok(missed(hard).every((r) => r.still_abnormal.every((x) => x.startsWith(`${r.decoy} `))), 'on a hard outage, only the decoy held it back');
  says(`${lab.notStopped} rollbacks of a wrong service: it said stopped ${lab.falseClears} times`);
  says(`${lab.stopped} rollbacks of the culprit: it said stopped on ${fixes.filter((r) => r.cleared).length}`);
  says(`not stopped after ${missed(hard).length} of the ${hard.length} in hard outages`);
  assert.ok(missed(normal).every((r) => r.still_abnormal.every((x) => / (cpu|memory)$/.test(x))), 'on a normal outage, only CPU or memory held it back');
  says(`after ${missed(normal).length} of the ${normal.length} in normal outages, held back only by CPU or memory`);
  assert.equal(re2.falseClears + lab.falseClears + demo.falseClears, 0, 'the README says it never said stopped when the outage had not');
  const real = re2.notStopped + lab.notStopped;
  says(`0 of the ${real} real windows where it had not stopped (at most ${(100 * (1 - 0.05 ** (1 / real))).toFixed(1)}% at 95% confidence`);
  says(`It did say not stopped after ${lab.falseAlarms} of ${lab.stopped} real fixes`);
});

test('the README figures for "the outage\'s symptoms stopped" are what the fix check records give', () => {
  const { re2, lab, demo } = f.fixcheck;
  const cpuOrMemory = (x) => / (cpu|memory)$/.test(x);
  const fixes = load('fixcheck-lab.jsonl').filter((r) => r.stopped);
  const missed = fixes.filter((r) => r.cleared === false);
  const partly = missed.filter((r) => r.partly);
  assert.equal(partly.length, lab.symptomsStopped);
  assert.ok(partly.every((r) => r.decoy && r.still_abnormal.every((x) => x.startsWith(`${r.decoy} `) && cpuOrMemory(x))), 'each a hard outage whose decoy was still running');
  says(`it now says the symptoms stopped after ${lab.symptomsStopped} of the ${lab.falseAlarms} where it said not stopped, each a hard outage whose decoy was still running`);
  says(`The ${fixes.filter((r) => r.cleared).length} it said stopped are unchanged`);
  const rest = missed.filter((r) => !r.partly);
  const own = rest.filter((r) => r.still_abnormal.some((x) => x.startsWith(`${r.rolled_back} `)));
  assert.ok(own.every((r) => r.still_abnormal.filter((x) => x.startsWith(`${r.rolled_back} `)).every((x) => x.endsWith(' cpu'))));
  // that the others showed no latency or error rise in the incident's last minute: test/eval-fixcheck.test.js
  says(`The other ${rest.length} stay not stopped: in ${own.length} the rolled-back service's own CPU was still up (every service's CPU, above), and in ${rest.length - own.length} the incident's last minute showed no latency or error rise`);
  says(`Wrongly: after **${lab.falseSymptoms} of the ${lab.notStopped}** real wrong rollbacks, and on **${re2.falseSymptoms} of the ${re2.notStopped}** RE2 windows, whichever service had been rolled back`);
  assert.equal(demo.symptomsStopped + demo.falseSymptoms, 0, 'the demo replay never says it');
  // where only the CPU or memory of services other than the one rolled back was still abnormal: what the rule held back
  const onlyElsewhere = (r) => r.stopped === false && r.still_abnormal.length > 0
    && r.still_abnormal.every((x) => cpuOrMemory(x) && !x.startsWith(`${r.rolled_back} `));
  const labOnly = load('fixcheck-lab.jsonl').filter(onlyElsewhere);
  const re2Only = load('fixcheck-re2.jsonl').filter(onlyElsewhere);
  assert.ok([...labOnly, ...re2Only].every((r) => !r.partly));
  says(`${labOnly.length} of those ${lab.notStopped} rollbacks and ${re2Only.length} of those ${re2.notStopped} windows had only CPU or memory still abnormal`);
  says(`It said not stopped on all ${labOnly.length + re2Only.length}, because`);
  says(`for windows like those ${labOnly.length + re2Only.length}.`);
});

test('the README figures for "nothing stands out" are what its records give, design and held out apart', () => {
  const n = f.re2.nothingStandsOut;
  for (const [set, all] of [['quiet', 252], ['hidden', 252], ['real', 252]]) {
    assert.deepEqual([n[set].design.n, n[set].heldOut.n, n[set].all.n], [60, 192, all], set);
  }
  const cell = (t) => `${t.stopped} of ${t.fired}`;
  const held = (t) => `**${cell(t)} (${t.pct}%)**`;
  says(`| Quiet windows | ${cell(n.quiet.design)} | ${held(n.quiet.heldOut)} |`);
  says(`| Outages with the cause out of sight | ${cell(n.hidden.design)} | ${held(n.hidden.heldOut)} |`);
  says(`| Real outages (wrongly) | ${cell(n.real.design)} | ${held(n.real.heldOut)} |`);
  const { quiet: q, hidden: h } = n.ai;
  says(`it stops ${q.answered[0]} of the ${q.answered[1]} services Claude named on its own (${q.veryLikely[0]} of the ${q.veryLikely[1]} said "very likely"); with the cause out of sight, ${h.answered[0]} of ${h.answered[1]} (${h.veryLikely[0]} of ${h.veryLikely[1]})`);
  assert.deepEqual([q.answered[1], h.answered[1], q.veryLikely[1]], [f.re2.controlsAi.noFault.answered, f.re2.controlsAi.rootHidden.answered, f.re2.controlsAi.noFault.veryLikely]);
  const { graph, noGraph } = n.app;
  assert.equal(n.unsureRight[1], graph.right[1]);
  says(`answering only at "very likely" would still have named ${q.veryLikely[1]} of the ${q.answered[1]} services Claude named on quiet windows and ${h.veryLikely[1]} of the ${h.answered[1]} with the cause out of sight, and lost ${n.unsureRight[0]} of the ${n.unsureRight[1]} right answers given alone`);
  assert.deepEqual([graph.right[0], graph.wrong[0], noGraph.right[0]], [0, 0, 0], 'the README says none');
  says(`it stops none of the ${graph.right[1]} right answers given alone, only ${graph.handedOver[0]} hand-overs; without the call graph, ${noGraph.wrong[0]} of the ${noGraph.wrong[1]} wrong answers and none of the ${noGraph.right[1]} right ones`);
  says(`would lose ${n.logs.heldOut.right[0]} of their ${n.logs.heldOut.right[1]} right answers alone (${n.logs.all.right[0]} of ${n.logs.all.right[1]} on all 252), and on the ${n.firstLookRight[1]} outages it stops the no-AI first look still shows the cause first in ${n.firstLookRight[0]}`);
  assert.equal(n.firstLookRight[1], n.real.all.stopped);
  const late = n.late;
  assert.deepEqual([late[15].fired, late[30].fired], [252, 252], 'the README counts these of all 252');
  says(`Read 15 s late it stops ${late[15].stopped} of the 252 outages, 30 s late ${late[30].stopped}, and 60 s late ${late[60].stopped} of the ${late[60].fired} whose alarm still fired, ${late[60].firstLookRight[0]} of them outages the no-AI first look still had right`);
  says(`On RE3's ${n.re3.fired} outages (code-level faults, as the app reads them) it stops ${n.re3.stopped}`);
  says(`on the simulator's ${n.sim.fired} outages, the demo store's shop, ${n.sim.stopped};`);
});

test('the README figures for the guard on "very likely" are what its records give, beside the bar fixed beforehand', () => {
  const c = capFigures();
  const of = ([k, n]) => `${k} of ${n}`;
  const rows = { V1: 'in the last minute read: "likely" at most', V2: 'in the window Claude read: "likely" at most',
    V5: 'at an entry point, in that window: "likely" at most', V6: 'in the service named, in that window: "likely" at most',
    V3: 'in the last minute read: hand over', V4: 'in the window Claude read: hand over' };
  assert.deepEqual(Object.keys(rows).sort(), Object.keys(CAP_VARIANTS).sort(), 'the README says six');
  says('Six variants, and the bar each had to pass');
  for (const [v, words] of Object.entries(rows)) {
    const x = c.variants[v];
    const held = v === 'V1' ? `**${of(x.heldOut)} (${(100 * x.heldOut[0] / x.heldOut[1]).toFixed(1)}%)**` : of(x.heldOut);
    says(`| ${words} | ${of(x.quiet)} | ${of(x.hidden)} | ${of(x.design)} | ${held} |`);
  }
  const [cap, hand] = [CAP_BAR.cap, CAP_BAR.hand];
  says(`"Likely" at most had to change at least ${cap.changes} of the ${c.variants.V1.quiet[1]} on quiet windows and at most `
    + `${100 * cap.costs}% of the right answers in each real-outage column; a hand-over, at least ${hand.changes} of the `
    + `${c.variants.V3.quiet[1]} and at most ${100 * hand.costs}%.`);
  const { design, heldOut } = c.quietFires;
  const { n, faults } = c.outageFires;
  assert.equal(f.re2.nothingStandsOut.real.all.fired, 252);
  says(`(${design[0]} of the ${design[1]} where the alarm fired, ${heldOut[0]} of the ${heldOut[1]} held out), and on ${n} of the 252 outages, `
    + `${faults.disk + faults.socket} of them disk or socket faults`);
  const { high, mid } = c.bands.metricsOnly;
  says(`"very likely" right ${high[0]} times in ${high[1]}, "likely" ${mid[0]} in ${mid[1]})`);
});

test('what a verdict says outside its measured record is what the records give, word for word, and where it shows', () => {
  const o = outsideFigures();
  const { quiet, hidden } = o;
  assert.deepEqual(QUIET_WINDOWS, { named: quiet.named[0], of: quiet.fired[0] });
  assert.equal(OUTSIDE_RECORD, "No service's latency or error rate was abnormal in the last minute read. Sherlog's measured record "
    + `covers outages that show there; on quiet windows like this it named a service on its own ${quiet.named[0]} times in ${quiet.fired[0]}. `
    + 'Check before acting.');
  says(`it says instead: "${OUTSIDE_RECORD}"`);
  const ways = Object.values(o.real);
  assert.deepEqual(ways.map((w) => w.n), [252, 252, 252]);
  const [graph] = ways;
  for (const w of ways) assert.deepEqual(w, graph, 'the README says the same whichever way they are read');
  assert.equal(graph.wrongAlone, 0, 'the README says none wrong');
  says(`it shows on **${graph.shown} of the 252 benchmark outages (${graph.rightAlone} of them right answers given alone, none wrong`
    + ` and ${graph.handedOver} handed over)**, the same whether read from metrics with the call graph, without it or with Loki's logs`);
  assert.deepEqual([quiet.named[1], quiet.veryLikely[1], hidden.named[1]],
    [f.re2.controlsAi.noFault.answered, f.re2.controlsAi.noFault.veryLikely, f.re2.controlsAi.rootHidden.answered]);
  says(`on **${quiet.named[0]} of the ${quiet.named[1]} wrong names on quiet windows** (${quiet.veryLikely[0]} of the ${quiet.veryLikely[1]}`
    + ` said "very likely"), and on ${hidden.named[0]} of the ${hidden.named[1]} with the cause out of sight`);
});

test('what the panel and the settings page say "nothing stands out" has meant is what its records give', () => {
  const n = f.re2.nothingStandsOut;
  assert.deepEqual(MEASURED, {
    quiet: { stopped: n.quiet.heldOut.stopped, of: n.quiet.heldOut.fired },
    real: { stopped: n.real.heldOut.stopped, of: n.real.heldOut.fired },
    late: { seconds: 60, stopped: n.late[60].stopped, of: n.late[60].fired },
  });
});

test('the cost the README plans for "nothing stands out" on Claude is what the AI script plans from the records', () => {
  const ids = load('re2-truth.jsonl').map((r) => r.case_id);
  says(`plans about $${measuredCost(aiPlan(ids)).toFixed(2)} at what the design runs cost`);
});

test('the README and its docs quote no figure the records have since replaced', () => {
  // each was true of an earlier, smaller or flawed run; the current figures are checked above
  for (const old of ['60 outages, not all 252', '80% of 60', '54 of 60', '61 times in 62', '24 in 27 at "likely"',
    'p = 0.031', 'the AI pulls ahead']) {
    for (const path of DOCS) assert.ok(!normalised(read(path)).includes(old), `${path} still says "${old}"`);
  }
});
