import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checksOf, citedBy, duelWords, modelName, nextStepOf, progressLine, readOf, reasonWords, roleOf, rollbackWords, routeLine, sawOf,
  sentence, truthWords,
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
    { label: 'Citations checked by code', ok: true },
    { label: 'Explains all 3 abnormal services', ok: true },
  ]);
  const proved = checksOf({ ...RUN, rollback: { proves: true }, handoffs: [{ from: 'claude-haiku-5-5', to: 'claude-opus-5-5' }] });
  assert.deepEqual(proved.slice(2).map((c) => c.label), ['Rollback stopped the outage', 'Re-checked by Claude Opus']);
  const partial = checksOf({ ...RUN, verdict: { ...VERDICT, blast: { abnormal: ['cart', 'db'], explained: ['cart'] } } });
  assert.deepEqual(partial[1], { label: 'Explains 1 of 2 abnormal services', ok: null });
  const one = checksOf({ ...RUN, verdict: { ...VERDICT, blast: { abnormal: ['cart'], explained: ['cart'] } } });
  assert.equal(one[1].label, 'Explains the only abnormal service');
  const two = checksOf({ ...RUN, verdict: { ...VERDICT, blast: { abnormal: ['cart', 'db'], explained: ['cart', 'db'] } } });
  assert.equal(two[1].label, 'Explains both abnormal services');
});

test('a failed citation, a failed rollback and a fix that did not clear are shown as failed', () => {
  const run = { ...RUN, verdict: { causes: [{ service: 'cart', verified: false }] }, rollback: { proves: false },
    fixCheck: { cleared: false } };
  assert.deepEqual(checksOf(run), [
    { label: 'A citation failed the check', ok: false },
    { label: 'Rollback did not stop the outage', ok: false },
    { label: 'Fix did not clear it', ok: false },
  ]);
  assert.deepEqual(checksOf({ ...RUN, fixCheck: { cleared: true } }).at(-1), { label: 'Fix verified', ok: true });
  assert.deepEqual(checksOf({ phase: 'done' }), []);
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

test('while Claude investigates, the panel says how many calls so far and who is re-checking', () => {
  const trail = [{ id: 'c0' }, { id: 'c1' }, { id: 'c2' }];
  assert.equal(progressLine({ phase: 'investigating', trail, handoffs: [] }), '3 read-only calls so far');
  assert.equal(progressLine({ phase: 'investigating', trail: trail.slice(0, 1), handoffs: [{ from: 'claude-haiku-5-5', to: 'claude-opus-5-5' }] }),
    '1 read-only call so far · Claude Opus is re-checking');
  assert.equal(progressLine({ phase: 'investigating' }), null); // nothing saved yet
  assert.equal(progressLine({ phase: 'rolling_back', trail }), null); // a drill's finished trail is not live progress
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
  assert.deepEqual(roleOf(v, 'db'), { label: 'Abnormal, not explained', appearance: 'removed' });
  assert.deepEqual(roleOf(v, 'email'), { label: 'Looked normal', appearance: 'default' });
  assert.deepEqual(roleOf({}, 'email'), { label: 'Looked normal', appearance: 'default' });
});

test('the proof, the truth and the duel read as sentences', () => {
  assert.equal(sentence('nothing about it is abnormal'), 'Nothing about it is abnormal');
  assert.equal(sentence(''), '');
  assert.equal(reasonWords('it calls cart, so its latency_ms and error_rate can come from cart'),
    'It calls cart, so its latency and error rate can come from cart');
  assert.equal(reasonWords(undefined), '');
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
