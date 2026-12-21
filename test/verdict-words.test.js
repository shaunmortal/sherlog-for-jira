import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LATE_RECORD, QUIET_RECORD, anywayRequest, checksOf, citedBy, decisionOf, duelWords, explainsWords, handoverWhy, metricsInWords, modelName,
  nextStepOf, outsideRecord, progressLine, quietWhy, readOf, reasonWords, roleOf, rollbackWords, routeLine, sawOf, sentence, truthWords,
} from '../src/frontend/verdict-words.js';

const VERDICT = {
  answer: 'cart',
  causes: [{ service: 'cart', confidence: 0.85, verified: true, evidence: ['c2', 'c3'] },
    { service: 'checkout', confidence: 0.3, verified: false, evidence: ['c3'] }],
  blast: { abnormal: ['cart', 'checkout', 'frontend'], explained: ['cart', 'checkout', 'frontend'] },
  why_not: { checkout: 'it calls cart, so its latency_ms can come from cart', db: 'nothing about it is abnormal right now' },
};
const RUN = { kind: 'monitoring', phase: 'done', verdict: VERDICT };

test('the checks a verdict passed read as words, each marked passed, failed or neither', () => {
  assert.deepEqual(checksOf(RUN), [
    { label: 'Evidence checked by code', ok: true },
    { label: 'Explains all 3 abnormal services', ok: true },
  ]);
  const proved = checksOf({ ...RUN, rollback: { proves: true }, handoffs: [{ from: 'claude-haiku-5-5', to: 'claude-opus-5-5' }] });
  assert.deepEqual(proved.slice(2).map((c) => c.label), ['Rollback stopped the outage', 'Re-checked by Claude Opus']);
  const partial = checksOf({ ...RUN, verdict: { ...VERDICT, blast: { abnormal: ['cart', 'db'], explained: ['cart'] } } });
  assert.deepEqual(partial[1], { label: 'Explains 1 of the 2 abnormal services', ok: null });
  const one = checksOf({ ...RUN, verdict: { ...VERDICT, blast: { abnormal: ['cart'], explained: ['cart'] } } });
  assert.equal(one[1].label, 'Explains the only abnormal service');
  const two = checksOf({ ...RUN, verdict: { ...VERDICT, blast: { abnormal: ['cart', 'db'], explained: ['cart', 'db'] } } });
  assert.equal(two[1].label, 'Explains both abnormal services');
});

test('a failed citation, a failed rollback and a fix that did not clear are shown as failed', () => {
  const run = { ...RUN, verdict: { causes: [{ service: 'cart', verified: false }] }, rollback: { proves: false },
    fixCheck: { cleared: false } };
  assert.deepEqual(checksOf(run), [
    { label: 'Evidence failed the code check', ok: false },
    { label: 'Rollback did not stop the outage', ok: false },
    { label: 'Fix did not clear it', ok: false },
  ]);
  assert.deepEqual(checksOf({ ...RUN, fixCheck: { cleared: true } }).at(-1), { label: 'Fix verified', ok: true });
  assert.deepEqual(checksOf({ phase: 'done' }), []);
});

test("a fix check whose symptoms stopped is a fact, neither passed nor failed, and the fix can still be checked again", () => {
  const run = { ...RUN, rollbackKey: 'INC-7', fixCheck: { cleared: false, partly: true } };
  assert.deepEqual(checksOf(run).at(-1), { label: 'Symptoms stopped, fix not verified', ok: null });
  assert.equal(nextStepOf(run), 'verify');
});

test('a hand-over from the cheap model says why the strong one looked again', () => {
  const run = { ...RUN, handoffs: [{ from: 'claude-haiku-5-5', to: 'claude-opus-5-5', reason: 'cart would explain more of the outage than db' }] };
  assert.equal(routeLine(run), "Checked twice: Claude Haiku's first answer did not stand (cart would explain more of the outage than db), "
    + 'so Claude Opus investigated afresh.');
  // a run stored before hand-overs were kept still has the route
  const routed = { ...RUN, verdict: { ...VERDICT, route: ['claude-haiku-5-5', 'claude-opus-5-5'] } };
  assert.equal(routeLine(routed), "Checked twice: Claude Haiku's first answer did not stand, so Claude Opus investigated afresh.");
  assert.equal(checksOf(routed).at(-1).label, 'Re-checked by Claude Opus');
  assert.equal(routeLine(RUN), null);
  assert.equal(modelName(undefined), 'Claude Opus');
});

test('the strong model out of reach: no "checked twice", and the check it could not make is shown as not made', () => {
  const run = { ...RUN, handoffs: [{ from: 'claude-haiku-5-5', to: 'claude-opus-5-5', reason: 'confidence 70% is below 80%' }],
    verdict: { ...VERDICT, answer: null, escalation: 'the stronger model could not be reached, so a person decides', unreached: 'claude-opus-5-5' } };
  assert.equal(routeLine(run), "Claude Haiku's first answer did not stand (confidence 70% is below 80%), and Claude Opus could not be "
    + 'reached to investigate afresh, so a person decides.');
  assert.deepEqual(checksOf(run).at(-1), { label: 'Not re-checked: Claude Opus could not be reached', ok: false });
  assert.deepEqual(decisionOf(run), { cause: 'Handed to a person', sure: 'cart: very likely', words: 'very likely',
    why: 'The stronger model could not be reached, so a person decides. Look at cart first.' });
});

test("a verdict is outside its measured record only when its run's last minute read showed no latency or error rate abnormal and it names a suspect", () => {
  assert.equal(outsideRecord({ ...RUN, quietLastMinute: true }), true);
  assert.equal(outsideRecord(RUN), false);
  assert.equal(outsideRecord({ ...RUN, quietLastMinute: true, verdict: { causes: [], nothing: { why: 'calm' } } }), false);
  assert.equal(outsideRecord({ quietLastMinute: true, phase: 'investigating' }), false);
});

test('while Claude investigates, the panel says how many calls so far and who is re-checking', () => {
  const trail = [{ id: 'c0' }, { id: 'c1' }, { id: 'c2' }];
  assert.equal(progressLine({ phase: 'investigating', trail, handoffs: [] }), '3 read-only calls so far');
  assert.equal(progressLine({ phase: 'investigating', trail: trail.slice(0, 1), handoffs: [{ from: 'claude-haiku-5-5', to: 'claude-opus-5-5' }] }),
    '1 read-only call so far · Claude Opus is re-checking');
  assert.equal(progressLine({ phase: 'investigating' }), null); // nothing saved yet
  assert.equal(progressLine({ phase: 'rolling_back', trail }), null); // a drill's finished trail is not live progress
});

test('how much of the outage the answer explains reads as a person says it, never "1 of the 1"', () => {
  const blast = (abnormal, explained) => explainsWords({ abnormal: Array(abnormal).fill('s'), explained: Array(explained).fill('s') });
  assert.equal(blast(1, 1), 'the only abnormal service');
  assert.equal(blast(2, 2), 'both abnormal services');
  assert.equal(blast(4, 4), 'all 4 abnormal services');
  assert.equal(blast(4, 2), '2 of the 4 abnormal services');
  assert.equal(blast(1, 0), 'no abnormal service');
  assert.equal(blast(3, 0), 'no abnormal service');
  assert.equal(explainsWords({ abnormal: [], explained: [] }), null);
  assert.equal(explainsWords(undefined), null);
});

test("a hand-over's reason reads in plain words; one Sherlog does not know stays as it came", () => {
  assert.equal(handoverWhy('confidence 70% is below 80%'), 'the model was under 80% sure, so Sherlog names no cause');
  assert.equal(handoverWhy('top suspect failed verification (none of c3 shows cart abnormal)'),
    "the code check of the first suspect's evidence failed (none of c3 shows cart abnormal)");
  assert.equal(handoverWhy('no suspects submitted'), 'Claude named no suspect');
  assert.equal(handoverWhy('investigation failed: the model timed out'), 'investigation failed: the model timed out');
  assert.equal(handoverWhy(null), 'no verified answer');
});

// a run from monitoring whose store saw cart deployed 6 minutes before the outage began (src/deploys.js)
const DEPLOY = { service: 'cart', began: 1_800_000_000, at: 1_800_000_000 - 6 * 60, replicaset: 'cart-5d4f8c7b9d', namespace: 'shop' };

test('the decision line: the cause and when it was deployed, how sure in words, and nothing else to say', () => {
  assert.deepEqual(decisionOf({ ...RUN, deploy: DEPLOY }),
    { cause: 'Root cause: cart, deployed 6 minutes before the outage began', sure: 'Very likely', words: 'very likely', why: null });
  assert.deepEqual(decisionOf(RUN), { cause: 'Root cause: cart', sure: 'Very likely', words: 'very likely', why: null });
  const likely = { ...RUN, verdict: { ...VERDICT, causes: [{ ...VERDICT.causes[0], confidence: 0.8 }] } };
  assert.equal(decisionOf(likely).sure, 'Likely');
  // no deploy is named when none was found, it is another service's, or its name is in more than one namespace
  for (const deploy of [{ ...DEPLOY, at: null }, { ...DEPLOY, service: 'checkout' }, { ...DEPLOY, namespaces: 2 }]) {
    assert.equal(decisionOf({ ...RUN, deploy }).cause, 'Root cause: cart', JSON.stringify(deploy));
  }
});

test('the decision line of a hand-over: why, and which suspect to look at first, with its deploy', () => {
  const handed = { ...RUN, verdict: { ...VERDICT, answer: null, escalation: 'confidence 70% is below 80%',
    causes: [{ ...VERDICT.causes[0], confidence: 0.7 }] } };
  assert.deepEqual(decisionOf(handed), { cause: 'Handed to a person', sure: 'cart: unsure', words: 'unsure',
    why: 'The model was under 80% sure, so Sherlog names no cause. Look at cart first.' });
  assert.equal(decisionOf({ ...handed, deploy: DEPLOY }).why,
    'The model was under 80% sure, so Sherlog names no cause. Look at cart first, deployed 6 minutes before the outage began.');
  // no suspect at all: nothing to be sure of, and nobody to look at
  assert.deepEqual(decisionOf({ ...RUN, verdict: { answer: null, escalation: 'no suspects submitted', causes: [] } }),
    { cause: 'Handed to a person', sure: null, words: null, why: 'Claude named no suspect.' });
  assert.deepEqual(decisionOf({ phase: 'done' }), { cause: 'Handed to a person', sure: null, words: null, why: 'No verified answer.' });
});

test('the next step follows the loop: rollback, then the fix check, then the review', () => {
  assert.equal(nextStepOf(RUN), 'rollback');
  assert.equal(nextStepOf({ ...RUN, feedback: { right: false } }), 'review'); // the team said the answer was wrong
  assert.equal(nextStepOf({ ...RUN, rollbackKey: 'INC-7' }), 'verify');
  assert.equal(nextStepOf({ ...RUN, rollbackKey: 'INC-7', fixCheck: { cleared: false } }), 'verify');
  assert.equal(nextStepOf({ ...RUN, rollbackKey: 'INC-7', fixCheck: { cleared: true } }), 'review');
  assert.equal(nextStepOf({ ...RUN, kind: 'upload', rollbackKey: 'INC-7' }), 'review'); // no monitoring to read again
  assert.equal(nextStepOf({ ...RUN, kind: 'drill' }), 'review'); // the lab rolled it back already
  assert.equal(nextStepOf({ ...RUN, kind: 'drill', pirUrl: 'https://x/p' }), 'done');
});

test('each read-only call reads in plain words, and an unknown one stays as it came', () => {
  assert.equal(readOf('top_anomalies()'), 'Ranked every service by how far it moved from normal');
  assert.equal(readOf('get_metric(cart, latency_ms)'), 'Read the latency of cart');
  assert.equal(readOf('get_metric(memory_mb, cart)'), 'Read the memory of cart');
  assert.equal(readOf('get_metric(cart, queue_depth)'), 'Read the queue_depth of cart');
  assert.equal(readOf('get_logs(cart)'), 'Read the warnings and errors cart logged');
  assert.equal(readOf('get_dependencies(cart)'), 'Checked what cart calls, and what calls it');
  assert.equal(readOf('submit_ranking(x)'), 'submit_ranking(x)');
  assert.equal(readOf(undefined), 'An unknown call');
});

test('what a call showed reads in plain words; any other line stays as it came', () => {
  // lines as the engine's tools write them (src/engine/tools.js, on the sample outage)
  assert.equal(sawOf('normal 12.12 ± 2; now 413.6; z over the alarm window +200.0; abnormal since t-10s'),
    'Normal 12.12, now 413.6: abnormal since 10 s before the alarm');
  assert.equal(sawOf('normal 7.377 ± 2; now 8.1; z over the alarm window +0.6; not abnormal now'), 'Normal 7.377, now 8.1: not abnormal now');
  assert.equal(sawOf('normal 1 ± 2; now 9; z over the alarm window +9.0; abnormal since t+0s'), 'Normal 1, now 9: abnormal since the alarm');
  assert.equal(sawOf('normal 1 ± 2; now 9; z over the alarm window +9.0; abnormal since t+15s'), 'Normal 1, now 9: abnormal since 15 s after the alarm');
  assert.equal(sawOf('cart       latency_ms  z=+200.0   normal 12.12 -> now 413.6'), 'Most abnormal: the latency of cart, normal 12.12, now 413.6');
  assert.equal(sawOf('5 WARN/ERROR and 6 INFO lines in the last 8 min; newest 5:'), '5 warnings or errors in the last 8 min');
  assert.equal(sawOf('frontend (latency_ms z=+4.7)'), 'frontend: its latency is abnormal');
  assert.equal(sawOf('recommend (normal)'), 'recommend: normal');
  assert.equal(sawOf('the call failed'), 'the call failed');
  assert.equal(sawOf(undefined), '');
});

test('each call id lists the suspects citing it, and whether code accepted them', () => {
  const by = citedBy(VERDICT.causes);
  assert.deepEqual(by.get('c2'), [{ service: 'cart', verified: true }]);
  assert.deepEqual(by.get('c3'), [{ service: 'cart', verified: true }, { service: 'checkout', verified: false }]);
  assert.equal(by.get('c9'), undefined);
  assert.equal(citedBy(undefined).size, 0);
});

test('a ruled-out service is affected by the answer, abnormal on its own, or normal', () => {
  const v = { ...VERDICT, blast: { abnormal: ['cart', 'checkout', 'db'], explained: ['cart', 'checkout'] } };
  assert.deepEqual(roleOf(v, 'checkout'), { label: 'Affected by cart', appearance: 'moved' });
  assert.deepEqual(roleOf(v, 'db'), { label: 'Abnormal, not explained by cart', appearance: 'removed' });
  assert.deepEqual(roleOf(v, 'email'), { label: 'Looked normal', appearance: 'default' });
  assert.deepEqual(roleOf({}, 'email'), { label: 'Looked normal', appearance: 'default' });
});

test('the proof, the truth and the duel read as sentences', () => {
  assert.equal(sentence('nothing about it is abnormal'), 'Nothing about it is abnormal');
  assert.equal(sentence(''), '');
  assert.equal(reasonWords('it calls cart, so its latency_ms and error_rate can come from cart'),
    'It calls cart, so its latency and error rate can come from cart');
  assert.equal(reasonWords(undefined), '');
  assert.equal(metricsInWords('payment error_rate, cart latency_ms'), 'payment error rate, cart latency'); // not made a sentence
  assert.equal(metricsInWords(undefined), '');
  assert.equal(rollbackWords({ service: 'cart', proves: true }), 'Sherlog rolled back cart on the running system, and the outage stopped.');
  assert.equal(rollbackWords({ service: 'cart', proves: false, stillAlarming: ['db'] }),
    'Sherlog rolled back cart on the running system, and the outage kept going (still alarming: db).');
  assert.equal(rollbackWords(null), null);
  assert.equal(truthWords({ root: 'cart', fault: 'latency', decoy: 'db' }), 'cart (latency), with a harmless decoy on db.');
  assert.equal(truthWords({ root: 'cart', fault: 'latency' }), 'cart (latency).');
  assert.equal(truthWords(null), null);
  assert.equal(duelWords({ sherlogWon: true, score: { sherlog: 2, moriarty: 1 } }), 'Sherlog beat Moriarty. Duels so far: Sherlog 2, Moriarty 1.');
  assert.match(duelWords({ handedOver: true, suspectRight: true }), /^Moriarty wins this one: Sherlog's first suspect was right/);
  assert.equal(duelWords({}), 'Moriarty wins this one. Duels so far: Sherlog 0, Moriarty 0.');
  assert.equal(duelWords(null), null);
});

// --- the no-AI first look, and the chart of the root cause's worst reading ------------------------------------------
import { chartRows, firstLookBy, firstLookLines, firstLookVersus, readingSentence, readingTitle } from '../src/frontend/verdict-words.js';

const FIRST_LOOK = { by: 'graph', suspects: [
  { service: 'checkout', metric: 'latency_ms', normal: 132, now: 521 },
  { service: 'recommend', metric: 'memory_mb', normal: 379, now: 464 },
  { service: 'email', metric: 'error_rate', normal: 0.00125, now: 0.15 }] };

test('the first look reads one suspect a line, with units Sherlog knows and an error rate as a percentage', () => {
  assert.deepEqual(firstLookLines(FIRST_LOOK), [
    '1. checkout: latency about 521 ms, normally 132 ms',
    '2. recommend: memory about 464 MB, normally 379 MB',
    '3. email: error rate about 15%, normally 0.125%',
  ]);
  // a team's own cpu and memory are on its own scale: no unit is claimed
  assert.deepEqual(firstLookLines({ by: 'zscore', suspects: [{ service: 'db', metric: 'memory', normal: 100, now: 180 }] }),
    ['1. db: memory about 180, normally 100']);
  assert.deepEqual(firstLookLines(undefined), []);
  assert.match(firstLookBy(FIRST_LOOK), /through the call graph/);
  assert.match(firstLookBy({ by: 'zscore' }), /how far each service moved/);
});

test("the Why tab says whether Claude agreed with the first look or overruled it, with why not where it is known", () => {
  const run = { ...RUN, firstLook: FIRST_LOOK };
  assert.equal(firstLookVersus({ ...run, verdict: { ...VERDICT, answer: 'checkout' } }),
    'Plain rules, with no AI, put checkout first. Claude agreed, and plain code checked its citations.');
  assert.equal(firstLookVersus(run), 'Plain rules, with no AI, put checkout first. Claude overruled them and named cart: the first '
    + 'suspect by plain rules is sometimes only a victim of the real cause. Why not checkout? It calls cart, so its latency can come from cart.');
  const unnamed = firstLookVersus({ ...run, verdict: { ...VERDICT, why_not: {} } });
  assert.ok(unnamed.endsWith('only a victim of the real cause.'));
  const handed = { ...VERDICT, answer: null };
  assert.match(firstLookVersus({ ...run, verdict: handed }), /Claude suspected cart instead, and handed the decision to a person\.$/);
  assert.match(firstLookVersus({ ...run, verdict: { ...handed, causes: [{ service: 'checkout' }] } }), /Claude suspected it too/);
  assert.match(firstLookVersus({ ...run, verdict: { ...handed, causes: [] } }), /Claude named no suspect/);
  assert.equal(firstLookVersus(RUN), null); // a run older than the first look, or a drill
  assert.equal(firstLookVersus({ firstLook: FIRST_LOOK }), null);
});

const READING = { service: 'recommend', metric: 'memory_mb', normal: 380, now: 464, nowPoint: 16,
  before: [...Array(16).fill(380), 430, ...Array(7).fill(625)] };
const OLDER_READING = { service: 'recommend', metric: 'memory_mb', normal: 380, before: READING.before }; // saved before `now`

test('the chart draws the incident, and after a fix check the same reading then, on the same minute marks', () => {
  const rows = chartRows(READING);
  assert.equal(rows.length, 25);
  assert.deepEqual(rows[0], { minute: '0:00', value: 380, when: 'During the incident' });
  assert.deepEqual(rows[3], { minute: '1:15', value: 380, when: 'During the incident' });
  assert.deepEqual(rows[23], { minute: '9:35', value: 625, when: 'During the incident' });
  const both = chartRows({ ...READING, after: Array(24).fill(382) });
  assert.equal(both.length, 49);
  assert.deepEqual(both[24], { minute: '0:00', value: 382, when: 'After the rollback' });
  assert.deepEqual(chartRows(undefined), []);
  assert.equal(readingTitle(READING), 'Memory of recommend (MB)');
  assert.equal(readingTitle({ service: 'db', metric: 'memory' }), 'Memory of db');
  // an error rate is drawn as the percentage the sentence speaks of
  assert.equal(chartRows({ service: 'email', metric: 'error_rate', before: [0.005, 0.31] })[1].value, 31);
  assert.equal(readingTitle({ service: 'email', metric: 'error_rate' }), 'Error rate of email (%)');
});

test("the chart marks the level Claude read just after the alarm, as one point of its own at that minute", () => {
  assert.deepEqual(chartRows(READING).at(-1), { minute: '6:40', value: 464, when: 'Just after the alarm' }); // point 16
  assert.deepEqual(chartRows({ ...READING, after: Array(24).fill(382) }).at(-1), chartRows(READING).at(-1));
  assert.equal(chartRows({ service: 'email', metric: 'error_rate', now: 0.31, nowPoint: 1, before: [0.005, 0.31] }).at(-1).value, 31);
  // a run saved before the alarm was kept: the incident alone, as it was drawn then
  assert.deepEqual(chartRows(OLDER_READING).map((r) => r.when), Array(24).fill('During the incident'));
});

test('the sentence beside the chart says what it shows, for anyone who cannot read the chart', () => {
  // the healthy level, the level Claude's explanation quotes, and where the 10 minutes ended
  assert.equal(readingSentence(READING), 'Memory of recommend was about 380 MB when healthy and 464 MB just after the alarm, '
    + "when Sherlog read it. By the end of the incident's 10 minutes it was about 625 MB.");
  assert.equal(readingSentence({ ...READING, after: [...Array(23).fill(400), 382] }, { cleared: true, method: 'monitoring' }),
    'Memory of recommend was about 380 MB when healthy and 464 MB just after the alarm, when Sherlog read it. '
    + "By the end of the incident's 10 minutes it was about 625 MB. After the rollback it read about 382 MB.");
  assert.match(readingSentence(READING, { cleared: true, method: 'replay' }), /The demo store checks a fix by replaying the outage, which gives no readings to draw after it\.$/);
  // a spike that passed: the end of the 10 minutes is said as it was, not the spike
  assert.match(readingSentence({ ...READING, before: [380, 900, 381] }), /it was about 381 MB\.$/);
  assert.equal(readingSentence({ service: 'email', metric: 'error_rate', normal: 0.00125, now: 0.15, nowPoint: 1, before: [0, 0.36] }),
    "Error rate of email was about 0.125% when healthy and 15% just after the alarm, when Sherlog read it. By the end of the incident's 10 minutes it was about 36%.");
  // a run saved before the reading kept its level at the alarm says the rest
  assert.equal(readingSentence(OLDER_READING), "Memory of recommend was about 380 MB when healthy. By the end of the incident's 10 minutes it was about 625 MB.");
  assert.equal(readingSentence(undefined), null);
  assert.equal(readingSentence({ ...READING, before: [] }), null);
});

// --- nothing stands out (src/nothing-stands-out.js) -----------------------------------------------------------------

const WEAK = { why: 'weak', service: 'cart', metric: 'cpu_pct', z: 6.2 };
const CALM = { why: 'calm', service: 'db', metric: 'memory', z: 22.4 };
const QUIET = { kind: 'monitoring', phase: 'done', demo: false, end: 1765000000, verdict: { causes: [], nothing: WEAK } };

test('why nothing stands out, in words: the strongest reading, and for a calm alarm that requests are unharmed', () => {
  assert.equal(quietWhy(WEAK), 'the strongest reading, the CPU of cart, is 6.2 standard deviations above its healthy level, under 10');
  assert.equal(quietWhy(CALM), "no service's latency or error rate is abnormal in the last minute, and the strongest reading, the memory "
    + 'of db, is 22.4 standard deviations above its healthy level, under 30');
  assert.deepEqual(decisionOf(QUIET), { cause: 'Nothing stands out', sure: null, words: null,
    why: 'The strongest reading, the CPU of cart, is 6.2 standard deviations above its healthy level, under 10. Sherlog names no root cause and did not ask Claude.' });
});

test('when nothing stood out, the next step is to have Claude investigate anyway, the same 10 minutes, until a review is written', () => {
  assert.equal(nextStepOf(QUIET), 'anyway');
  assert.equal(nextStepOf({ ...QUIET, pirUrl: 'https://x/p' }), 'done');
  assert.deepEqual(anywayRequest(QUIET), { kind: 'monitoring', end: 1765000000, anyway: true });
  assert.deepEqual(anywayRequest({ ...QUIET, demo: true }), { kind: 'monitoring', end: 1765000000, demoStore: true, anyway: true });
});

test('what the rule is and what it has meant, in the words the panel and the settings page show', () => {
  assert.match(QUIET_RECORD, /under 10 standard deviations .* or under 30 with no service's latency or error rate abnormal in the last minute\./);
  assert.match(QUIET_RECORD, /it said so for 134 of 148 quiet windows where the alarm fired, and wrongly for 11 of 192 benchmark outages\.$/);
  assert.equal(LATE_RECORD, "That was with each outage's start stated exactly. Stated 60 s late, so that the healthy minutes already held "
    + 'the outage, it said so wrongly for 188 of 240.');
});

// --- the evidence in one line, the calls in one line, the outage before its cause, and the glance's line ----------

import { callsLine, evidenceLine, glanceLine, symptomLine } from '../src/frontend/verdict-words.js';

/** A root cause from monitoring as the demo store's checkout leak leaves it: 9 calls, 2 of them cited for checkout. */
const LEAK = {
  kind: 'monitoring', phase: 'done', demo: true,
  firstLook: { by: 'graph', suspects: [{ service: 'checkout', metric: 'memory_mb', normal: 259, now: 507 },
    { service: 'payment', metric: 'error_rate', normal: 0.002, now: 0.31 }, { service: 'frontend', metric: 'latency_ms', normal: 101, now: 128 }] },
  verdict: {
    answer: 'checkout',
    causes: [{ service: 'checkout', confidence: 0.82, verified: true, evidence: ['c2', 'c3', 'c4'], verify_note: 'c2, c3 show checkout abnormal' },
      { service: 'cache', confidence: 0.2, verified: false, evidence: ['c7'], verify_note: 'none of c7 shows cache abnormal' }],
    blast: { abnormal: ['checkout', 'payment', 'frontend'], explained: ['checkout', 'frontend'] },
    why_not: { payment: 'nothing about it is abnormal right now' },
  },
  trail: [
    { id: 'c0', call: 'top_anomalies()', saw: 'checkout   memory_mb   z= +29.6   normal 259 -> now 507' },
    { id: 'c1', call: 'get_dependencies(checkout)', saw: 'checkout (memory_mb z=+29.6)' },
    { id: 'c2', call: 'get_metric(checkout, memory_mb)', saw: 'normal 259 ± 6; now 507; z over the alarm window +29.6; abnormal since t-10s' },
    { id: 'c3', call: 'get_metric(checkout, latency_ms)', saw: 'normal 101 ± 2; now 128; z over the alarm window +5.1; not abnormal now' },
    { id: 'c4', call: 'get_logs(checkout)', saw: '0 WARN/ERROR and 3 INFO lines in the last 7 min; newest 0:' },
    { id: 'c5', call: 'get_dependencies(payment)', saw: 'payment (normal)' },
    { id: 'c6', call: 'get_metric(memory_mb, cache)', saw: 'normal 500 ± 6; now 514; z over the alarm window +1.2; not abnormal now' },
    { id: 'c7', call: 'get_metric(cache, cpu_pct)', saw: 'normal 20 ± 1.5; now 21; z over the alarm window +0.4; not abnormal now' },
    { id: 'c8', call: 'get_logs(payment)', saw: '0 WARN/ERROR and 2 INFO lines in the last 7 min; newest 0:' },
  ],
  reading: { service: 'checkout', metric: 'memory_mb', normal: 259, now: 507, nowPoint: 19, before: [259, 507] },
};

test("the verdict's head says, in one line, how many calls back the root cause and how far its worst reading moved, from the run alone", () => {
  // c4 is cited too, but plain code found only c2 and c3 show checkout abnormal: only those are counted
  assert.equal(evidenceLine(LEAK), 'Memory of checkout went from about 259 MB when healthy to 507 MB just after the alarm; '
    + "2 of Sherlog's 9 read-only calls show it abnormal, each checked by plain code.");
  const one = { ...LEAK, verdict: { ...LEAK.verdict, causes: [{ ...LEAK.verdict.causes[0], verify_note: 'c2 show checkout abnormal' }] } };
  assert.match(evidenceLine(one), /; 1 of Sherlog's 9 read-only calls shows it abnormal, checked by plain code\.$/);
  // a drill keeps no reading, and a run saved before the alarm's level was kept says only the calls
  const calls = "2 of Sherlog's 9 read-only calls show checkout abnormal, each checked by plain code.";
  assert.equal(evidenceLine({ ...LEAK, reading: undefined }), calls);
  assert.equal(evidenceLine({ ...LEAK, reading: { ...LEAK.reading, now: undefined } }), calls);
  // a note Sherlog cannot read, or a cited call the trail did not keep, is never counted
  const unread = { ...LEAK, verdict: { ...LEAK.verdict, causes: [{ ...LEAK.verdict.causes[0], verify_note: null }] } };
  assert.equal(evidenceLine(unread), 'Memory of checkout went from about 259 MB when healthy to 507 MB just after the alarm.');
  assert.equal(evidenceLine({ ...unread, reading: undefined }), null);
  assert.match(evidenceLine({ ...LEAK, trail: LEAK.trail.slice(0, 3) }), /; 1 of Sherlog's 3 read-only calls shows it abnormal/);
  // a hand-over or nothing standing out names no root cause, so there is no evidence for one to sum up
  assert.equal(evidenceLine({ ...LEAK, verdict: { ...LEAK.verdict, answer: null } }), null);
  assert.equal(evidenceLine({ phase: 'done', verdict: { causes: [], nothing: { why: 'weak', service: 'cart', metric: 'cpu_pct', z: 6.2 } } }), null);
});

test("the Evidence tab's calls in one line: how many, which back each suspect, and which showed a service not abnormal", () => {
  assert.equal(callsLine(LEAK), "Sherlog made 9 read-only calls: 2 cited for checkout show it abnormal; cache's citations failed the check; "
    + "3 showed payment, cache's memory and cache's CPU not abnormal.");
  // c3 read checkout's latency not abnormal now, but plain code found it backs checkout: it is never said both ways
  assert.doesNotMatch(callsLine(LEAK), /checkout's latency/);
  const lone = { ...LEAK, verdict: { answer: 'checkout', causes: [{ ...LEAK.verdict.causes[0], verify_note: 'c2 show checkout abnormal' }] },
    trail: [LEAK.trail[2], LEAK.trail[5]] };
  assert.equal(callsLine(lone), 'Sherlog made 2 read-only calls: 1 cited for checkout shows it abnormal; 1 showed payment not abnormal.');
  assert.equal(callsLine({ ...lone, verdict: { causes: [] }, trail: [LEAK.trail[0]] }), 'Sherlog made 1 read-only call.');
  assert.equal(callsLine({ ...LEAK, trail: [] }), null);
  assert.equal(callsLine({ phase: 'done' }), null);
});

test("the Why tab names the outage first: which other services were abnormal, and the first look's reading of the last of them", () => {
  // the first look kept payment and frontend; frontend, ranked last, is the one nearer the front door
  assert.equal(symptomLine(LEAK), 'the latency of frontend went from about 101 ms when healthy to 128 ms just after the alarm; '
    + 'payment and frontend were abnormal as well as checkout.');
  const unread = { ...LEAK, firstLook: { by: 'graph', suspects: LEAK.firstLook.suspects.slice(0, 1) } };
  assert.equal(symptomLine(unread), 'payment and frontend were abnormal as well as checkout.');
  const one = { ...unread, verdict: { ...LEAK.verdict, blast: { abnormal: ['checkout', 'frontend'], explained: ['checkout', 'frontend'] } } };
  assert.equal(symptomLine(one), 'frontend was abnormal as well as checkout.');
  // an outage of the root cause alone, a hand-over (no blast radius) and a run with no first look
  assert.equal(symptomLine({ ...LEAK, verdict: { ...LEAK.verdict, blast: { abnormal: ['checkout'], explained: ['checkout'] } } }), null);
  assert.equal(symptomLine({ ...LEAK, verdict: { ...LEAK.verdict, answer: null, blast: undefined } }), null);
  assert.equal(symptomLine({ ...LEAK, firstLook: undefined }), 'payment and frontend were abnormal as well as checkout.');
});

test("the glance's one line: how sure, that code checked the evidence and what rolling back found; else the verdict's own line", () => {
  assert.equal(glanceLine(LEAK), 'Likely · evidence checked');
  assert.equal(glanceLine({ ...LEAK, fixCheck: { cleared: true } }), 'Likely · evidence checked · fix verified');
  assert.equal(glanceLine({ ...LEAK, fixCheck: { cleared: false, partly: true } }), 'Likely · evidence checked · symptoms stopped, fix not verified');
  assert.equal(glanceLine({ ...LEAK, rollback: { proves: false } }), 'Likely · evidence checked · rollback did not stop the outage');
  const handed = { ...LEAK, verdict: { ...LEAK.verdict, answer: null, escalation: 'confidence 70% is below 80%' } };
  assert.equal(glanceLine(handed), decisionOf(handed).why);
  assert.equal(glanceLine(QUIET), decisionOf(QUIET).why);
});
