import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize, toRow, slim, propertyOf } from '../src/dashboard.js';

const RUNS = [
  { issueKey: 'INC-1', kind: 'drill', phase: 'done', service: 'payments', fault: 'latency', updatedAt: 3,
    verdict: { answer: 'payments', causes: [{ service: 'payments', confidence: 0.85 }] },
    rollback: { service: 'payments', proves: true }, truth: { root: 'payments', aiRight: true }, pirUrl: 'https://x/p' },
  { issueKey: 'INC-2', kind: 'sample', phase: 'done', updatedAt: 5, feedback: { right: true },
    verdict: { answer: 'cache', causes: [{ service: 'cache', confidence: 0.85 }] } },
  { issueKey: 'INC-3', kind: 'moriarty', phase: 'done', updatedAt: 4,
    verdict: { answer: null, escalation: 'confidence 55% is below 80%', causes: [{ service: 'catalog', confidence: 0.55 }] },
    rollback: { service: 'catalog', proves: false }, duel: { sherlogWon: false, score: { sherlog: 3, moriarty: 6 } } },
  { issueKey: 'INC-4', kind: 'upload', phase: 'investigating', updatedAt: 6 },
  { issueKey: 'INC-5', kind: 'upload', phase: 'done', updatedAt: 2, feedback: { right: false, cause: 'db' },
    verdict: { answer: 'api', causes: [{ service: 'api', confidence: 0.9 }] } },
];

test('the totals count only finished runs, and say what each number is out of', () => {
  assert.deepEqual(summarize(RUNS), {
    finished: 4, running: 1, answered: 3, handedOver: 1, nothingStoodOut: 0,
    rolledBack: 2, proved: 1, fixChecked: 0, fixVerified: 0, fixPartly: 0, reviewed: 2, confirmed: 1, duel: { sherlog: 3, moriarty: 6 }, truthKnown: 1, truthRight: 1,
  });
  assert.deepEqual(summarize([]), {
    finished: 0, running: 0, answered: 0, handedOver: 0, nothingStoodOut: 0, rolledBack: 0, proved: 0, fixChecked: 0, fixVerified: 0, fixPartly: 0, reviewed: 0, confirmed: 0, duel: null,
    truthKnown: 0, truthRight: 0,
  });
});

test('a row says what was run, the verdict, the proof and what the team said', () => {
  assert.deepEqual(toRow(RUNS[0]), { issueKey: 'INC-1', what: 'Drill: payments · latency', verdict: 'payments · very likely',
    answered: true, proof: 'Outage stopped', proved: true, partly: false, team: 'n/a: the lab knows the truth', review: 'https://x/p', when: 3 });
  assert.equal(toRow(RUNS[2]).verdict, 'Handed to a person · first suspect catalog');
  assert.equal(toRow(RUNS[2]).proof, 'Outage kept going');
  assert.equal(toRow(RUNS[3]).verdict, 'Working…');
  assert.equal(toRow(RUNS[4]).team, 'Corrected: db');
  assert.equal(toRow(RUNS[1]).team, 'Confirmed');
});

test('only what the page shows leaves storage: no drafts, no reasons', () => {
  const kept = slim('run:INC-2', { ...RUNS[1], verdict: { ...RUNS[1].verdict, ticket_note: 'draft', customer_update: 'draft' } });
  assert.equal(kept.issueKey, 'INC-2');
  assert.equal(kept.verdict.ticket_note, undefined);
  assert.equal(kept.verdict.customer_update, undefined);
  assert.deepEqual(slim('run:INC-1', RUNS[0]).truth, { root: 'payments', aiRight: true });
});

test("a verified fix is the proof for a team's own incident", () => {
  const run = { issueKey: 'INC-4', kind: 'monitoring', phase: 'done', updatedAt: 1, verdict: { answer: 'checkout', causes: [] },
    fixCheck: { cleared: true, service: 'checkout', method: 'monitoring' } };
  assert.equal(toRow(run).proof, 'Fix verified');
  assert.equal(toRow(run).proved, true);
  assert.equal(toRow({ ...run, fixCheck: { cleared: false, service: 'cart' } }).proof, 'Fix did not clear it');
  assert.deepEqual(slim('run:INC-4', run).fixCheck, run.fixCheck);
});

test("a fix check whose symptoms stopped is shown so, neither proved nor failed, and counted apart from fixes verified", () => {
  const partly = { issueKey: 'INC-4', kind: 'monitoring', phase: 'done', updatedAt: 1, verdict: { answer: 'checkout', causes: [] },
    fixCheck: { cleared: false, partly: true, service: 'checkout', method: 'monitoring', stillAbnormal: ['cache memory'] } };
  assert.deepEqual([toRow(partly).proof, toRow(partly).proved, toRow(partly).partly], ['Symptoms stopped', false, true]);
  assert.equal(propertyOf(partly).proof, 'symptoms_stopped');
  const verified = { ...partly, fixCheck: { cleared: true, service: 'checkout', method: 'monitoring', stillAbnormal: [] } };
  const t = summarize([partly, verified, { ...partly, fixCheck: { cleared: false } }]);
  assert.deepEqual([t.fixChecked, t.fixVerified, t.fixPartly], [3, 1, 1]);
  // a lab rollback is the proof shown first, and it is never partly
  assert.equal(toRow({ ...partly, rollback: { service: 'checkout', proves: false } }).partly, false);
});

test("the team's fix checks are counted apart from the lab's rollbacks", () => {
  const done = (fixCheck) => ({ phase: 'done', kind: 'monitoring', updatedAt: 1, verdict: { answer: 'db', causes: [] }, fixCheck });
  const t = summarize([done({ cleared: true }), done({ cleared: false }), done(undefined)]);
  assert.equal(t.fixChecked, 2);
  assert.equal(t.fixVerified, 1);
  assert.equal(t.rolledBack, 0);
});

test('the verdict as a JQL-searchable property: what state, which service, how sure, what proved it', () => {
  const answered = { phase: 'done', kind: 'monitoring', verdict: { answer: 'payments', causes: [{ service: 'payments', confidence: 0.85 }] },
    fixCheck: { cleared: true } };
  assert.deepEqual(propertyOf(answered), { state: 'answered', root: 'payments', suspect: 'payments', confidence: 85, proof: 'fix_verified', kind: 'monitoring' });
  const handed = { phase: 'done', kind: 'upload', verdict: { answer: null, causes: [{ service: 'cart', confidence: 0.6 }] } };
  assert.deepEqual(propertyOf(handed), { state: 'handed_over', root: '', suspect: 'cart', confidence: 60, proof: 'none', kind: 'upload' });
  assert.equal(propertyOf({ phase: 'done', kind: 'drill', verdict: { answer: 'a', causes: [] }, rollback: { proves: true } }).proof, 'rollback_stopped');
  assert.equal(propertyOf({ phase: 'failed' }).state, 'failed');
  assert.equal(propertyOf({ phase: 'investigating' }).state, 'investigating');
});

test('a run where nothing stood out is counted apart from hand-overs, shown in words and searchable', () => {
  const quiet = { issueKey: 'INC-6', kind: 'monitoring', phase: 'done', updatedAt: 7,
    verdict: { causes: [], nothing: { why: 'calm', service: 'db', metric: 'memory', z: 22.4 } } };
  const kept = slim('run:INC-6', quiet);
  assert.deepEqual(kept.verdict, { answer: null, escalation: null, nothing: true, causes: [] });
  assert.equal(kept.metric, null); // no root cause, so no reading to match "Seen before" by
  assert.equal(toRow(kept).verdict, 'Nothing stands out');
  const t = summarize([...RUNS, kept]);
  assert.deepEqual([t.finished, t.answered, t.handedOver, t.nothingStoodOut], [5, 3, 1, 1]);
  assert.equal(propertyOf(quiet).state, 'nothing_stands_out');
  assert.equal(slim('run:INC-2', RUNS[1]).verdict.nothing, undefined);
});
