// The dashboard's plain values, one behaviour at a time: what leaves storage for the page, what each total counts,
// every wording a table row can show, and every value of the JQL-searchable property.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { propertyOf, slim, summarize, toRow } from '../src/dashboard.js';

const SCORE = { sherlog: 3, moriarty: 6 };

// --- slim -----------------------------------------------------------------------------------------------------

test('a run with nothing optional is slimmed to nulls, a zero time and no demo flag', () => {
  assert.deepEqual(slim('run:INC-1', { kind: 'upload', phase: 'investigating' }), {
    issueKey: 'INC-1', kind: 'upload', phase: 'investigating', service: null, metric: null, fault: null, demo: false, updatedAt: 0,
    pirUrl: null, feedback: null, verdict: null, rollback: null, duel: null, truth: null, fixCheck: null, rollbackRequested: false,
  });
});

test('only a leading run: is taken off the storage key', () => {
  assert.equal(slim('rerun:INC-1', { kind: 'upload', phase: 'done' }).issueKey, 'rerun:INC-1');
});

test('a drill keeps its service, fault, time, review link and feedback', () => {
  const feedback = { right: false, cause: 'db' };

  const kept = slim('run:INC-1', { kind: 'drill', phase: 'done', service: 'payments', fault: 'latency', updatedAt: 7, pirUrl: 'https://x/p', feedback });

  assert.deepEqual([kept.service, kept.fault, kept.updatedAt, kept.pirUrl, kept.feedback], ['payments', 'latency', 7, 'https://x/p', feedback]);
});

test('a demo run is marked as one', () => {
  assert.equal(slim('run:INC-1', { kind: 'monitoring', phase: 'done', demo: true }).demo, true);
});

test('a verdict keeps its answer, its escalation and only the first suspect with how sure', () => {
  const verdict = { answer: null, escalation: 'confidence 60% is below 80%', ticket_note: 'draft',
    causes: [{ service: 'cart', confidence: 0.6, reason: 'slow' }, { service: 'cache', confidence: 0.3, reason: 'slower' }] };

  assert.deepEqual(slim('run:INC-1', { kind: 'upload', phase: 'done', verdict }).verdict,
    { answer: null, escalation: 'confidence 60% is below 80%', causes: [{ service: 'cart', confidence: 0.6 }] });
});

test("the root cause's reading is kept: the charted one, else the first look's for the first suspect, else none", () => {
  const firstLook = { by: 'graph', suspects: [{ service: 'cart', metric: 'cpu' }, { service: 'cache', metric: 'memory' }] };
  const answered = { answer: 'cache', causes: [{ service: 'cache', confidence: 0.9 }] };
  const handedOver = { answer: null, causes: [{ service: 'cache', confidence: 0.6 }] };

  assert.equal(slim('run:INC-1', { phase: 'done', verdict: answered, reading: { service: 'cache', metric: 'latency_ms' }, firstLook }).metric, 'latency_ms');
  assert.equal(slim('run:INC-1', { phase: 'done', verdict: handedOver, firstLook }).metric, 'memory');
  assert.equal(slim('run:INC-1', { phase: 'done', verdict: { ...handedOver, causes: [{ service: 'email' }] }, firstLook }).metric, null);
  assert.equal(slim('run:INC-1', { phase: 'done', verdict: { answer: null, causes: [] }, firstLook }).metric, null);
});

test('an answered verdict keeps the answer', () => {
  const verdict = { answer: 'cache', escalation: null, causes: [{ service: 'cache', confidence: 0.9 }] };

  assert.equal(slim('run:INC-1', { kind: 'upload', phase: 'done', verdict }).verdict.answer, 'cache');
});

test('a verdict with nothing in it is kept as no answer, no escalation and no suspects', () => {
  assert.deepEqual(slim('run:INC-1', { kind: 'upload', phase: 'done', verdict: {} }).verdict, { answer: null, escalation: null, causes: [] });
});

test('a first suspect with no stated confidence keeps null for it', () => {
  const verdict = { answer: null, causes: [{ service: 'cart' }] };

  assert.deepEqual(slim('run:INC-1', { kind: 'upload', phase: 'done', verdict }).verdict.causes, [{ service: 'cart', confidence: null }]);
});

test('a rollback keeps its service and a plain yes on whether it stopped the outage', () => {
  const rollback = { service: 'cache', proves: 1, events: ['rolled back'] };

  assert.deepEqual(slim('run:INC-1', { kind: 'drill', phase: 'done', rollback }).rollback, { service: 'cache', proves: true });
});

test('a rollback that has not said whether it worked counts as not proving the cause', () => {
  assert.deepEqual(slim('run:INC-1', { kind: 'drill', phase: 'done', rollback: { service: 'cache' } }).rollback, { service: 'cache', proves: false });
});

test('a duel keeps only its score', () => {
  const duel = { sherlogWon: false, score: SCORE, rounds: [1, 2, 3] };

  assert.deepEqual(slim('run:INC-1', { kind: 'moriarty', phase: 'done', duel }).duel, { score: SCORE });
});

test('a duel with no score yet is left out', () => {
  assert.equal(slim('run:INC-1', { kind: 'moriarty', phase: 'investigating', duel: {} }).duel, null);
});

test('a known truth with no word on the first suspect counts as not right', () => {
  assert.deepEqual(slim('run:INC-1', { kind: 'drill', phase: 'done', truth: { root: 'db', fault: 'cpu' } }).truth, { root: 'db', aiRight: false });
});

// --- summarize ------------------------------------------------------------------------------------------------

test('a failed run is neither finished nor running', () => {
  const totals = summarize([{ phase: 'failed' }]);

  assert.deepEqual([totals.finished, totals.running], [0, 0]);
});

test('a finished run with no verdict is neither answered nor handed over', () => {
  const totals = summarize([{ phase: 'done' }]);

  assert.deepEqual([totals.finished, totals.answered, totals.handedOver], [1, 0, 0]);
});

test('the duel score shown is the one updated last, wherever it sits in the list', () => {
  const duel = (updatedAt, sherlog) => ({ phase: 'done', kind: 'moriarty', updatedAt, duel: { score: { sherlog, moriarty: 0 } } });

  assert.deepEqual(summarize([duel(1, 10), duel(9, 30), duel(5, 20)]).duel, { sherlog: 30, moriarty: 0 });
});

test('a duel still being fought is not the score shown', () => {
  assert.equal(summarize([{ phase: 'investigating', kind: 'moriarty', updatedAt: 9, duel: { score: SCORE } }]).duel, null);
});

test('a known truth where the first suspect was wrong is counted as known, not as right', () => {
  const totals = summarize([{ phase: 'done', truth: { root: 'db', aiRight: false } }]);

  assert.deepEqual([totals.truthKnown, totals.truthRight], [1, 0]);
});

// --- toRow ----------------------------------------------------------------------------------------------------

test('a Moriarty run is called a Moriarty duel', () => {
  assert.equal(toRow({ kind: 'moriarty', phase: 'done' }).what, 'Moriarty duel');
});

test('a sample run is called a sample outage', () => {
  assert.equal(toRow({ kind: 'sample', phase: 'done' }).what, 'Sample outage');
});

test('a run on the demo store is called demo monitoring', () => {
  assert.equal(toRow({ kind: 'monitoring', phase: 'done', demo: true }).what, 'Demo monitoring');
});

test("a run on the team's own store is called your monitoring", () => {
  assert.equal(toRow({ kind: 'monitoring', phase: 'done' }).what, 'Your monitoring');
});

test('any other run is attached telemetry', () => {
  assert.equal(toRow({ kind: 'upload', phase: 'done' }).what, 'Attached telemetry');
});

test('a failed run says Failed, whatever verdict it holds', () => {
  assert.equal(toRow({ kind: 'upload', phase: 'failed', verdict: { answer: 'cache', causes: [] } }).verdict, 'Failed');
});

test('a hand-over with no suspect says only that it went to a person', () => {
  assert.equal(toRow({ kind: 'upload', phase: 'done', verdict: { answer: null } }).verdict, 'Handed to a person');
});

test('a run handed to a person is not answered', () => {
  assert.equal(toRow({ kind: 'upload', phase: 'done', verdict: { answer: null, causes: [{ service: 'cart', confidence: 0.6 }] } }).answered, false);
});

test('a Moriarty duel needs no word from the team: the lab knows the truth', () => {
  assert.equal(toRow({ kind: 'moriarty', phase: 'done' }).team, 'The lab knows the truth');
});

test('a demo run needs no word from the team: the demo knows the truth', () => {
  assert.equal(toRow({ kind: 'monitoring', phase: 'done', demo: true }).team, 'The demo knows the truth');
});

test('a run nobody has judged says so', () => {
  assert.equal(toRow({ kind: 'upload', phase: 'done' }).team, 'Not judged yet');
});

test('a correction that names no cause says only Corrected', () => {
  assert.equal(toRow({ kind: 'upload', phase: 'done', feedback: { right: false, cause: null } }).team, 'Corrected');
});

test('with no rollback and no fix check there is no proof, and the row says why', () => {
  const row = toRow({ kind: 'upload', phase: 'done', verdict: { answer: 'db' } });

  assert.deepEqual([row.proof, row.checked, row.proved], ['No rollback yet', false, false]);
});

test('a rollback is the proof shown, ahead of a fix check', () => {
  const row = toRow({ kind: 'drill', phase: 'done', rollback: { service: 'cache', proves: true }, fixCheck: { cleared: false } });

  assert.equal(row.proof, 'Outage stopped');
});

test('a row with no review link and no time shows null and zero', () => {
  const row = toRow({ kind: 'upload', phase: 'done' });

  assert.deepEqual([row.review, row.when], [null, 0]);
});

// --- propertyOf -----------------------------------------------------------------------------------------------

test('an issue with no run is searchable as investigating, with nothing else known', () => {
  assert.deepEqual(propertyOf(undefined), { state: 'investigating', root: '', suspect: '', confidence: 0, proof: 'none', kind: '' });
});

test('a fix that did not clear the outage is searchable as fix_failed', () => {
  assert.equal(propertyOf({ phase: 'done', kind: 'monitoring', fixCheck: { cleared: false } }).proof, 'fix_failed');
});

test('a rollback that did not stop the outage is searchable as rollback_failed', () => {
  assert.equal(propertyOf({ phase: 'done', kind: 'drill', rollback: { proves: false } }).proof, 'rollback_failed');
});

test('a fix check is the proof searched for, ahead of a rollback', () => {
  assert.equal(propertyOf({ phase: 'done', kind: 'monitoring', fixCheck: { cleared: true }, rollback: { proves: false } }).proof, 'fix_verified');
});

test('confidence is searchable as a whole percent', () => {
  assert.equal(propertyOf({ phase: 'done', kind: 'upload', verdict: { answer: null, causes: [{ service: 'cart', confidence: 0.125 }] } }).confidence, 13);
});

test('a finished run with no suspects has an empty suspect and zero confidence', () => {
  const property = propertyOf({ phase: 'done', kind: 'upload', verdict: { answer: null, causes: [] } });

  assert.deepEqual([property.suspect, property.confidence], ['', 0]);
});
