// The optional resolve gate's decision, from the stored run and any sign-off: it refuses only while Sherlog's answer
// from monitoring waits on its fix check, and lets everything else through, a storage failure included.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkResolve, cleanReason, gateDecision, needsFixCheck } from '../src/gate.js';

const ANSWERED = { kind: 'monitoring', phase: 'done', requestId: 'R1', verdict: { answer: 'checkout', causes: [] } };
const SIGNED = { by: 'Ada', at: 1, reason: 'Rolled back by hand and watched the graphs', requestId: 'R1' };

test('the gate refuses only an answer from monitoring whose fix has not cleared and nobody signed off', () => {
  const cases = [
    ['no run', null, null, true],
    ['running', { kind: 'monitoring', phase: 'investigating', requestId: 'R1' }, null, true],
    ['failed', { kind: 'monitoring', phase: 'failed', requestId: 'R1', error: 'x' }, null, true],
    ['handed to a person', { ...ANSWERED, verdict: { answer: null, causes: [] } }, null, true],
    ['nothing stood out', { ...ANSWERED, verdict: { causes: [], nothing: { why: 'weak', service: 'db', metric: 'cpu', z: 6.2 } } }, null, true],
    ['answered from a file, with no monitoring to read again', { ...ANSWERED, kind: 'upload' }, null, true],
    ['answered without a fix check', ANSWERED, null, false],
    ['rollback requested, fix not checked', { ...ANSWERED, rollbackKey: 'INC-2' }, null, false],
    ['fix cleared', { ...ANSWERED, rollbackKey: 'INC-2', fixCheck: { cleared: true } }, null, true],
    ['fix failed', { ...ANSWERED, rollbackKey: 'INC-2', fixCheck: { cleared: false } }, null, false],
    ['signed off', ANSWERED, SIGNED, true],
    ['signed off on an earlier run', ANSWERED, { ...SIGNED, requestId: 'R0' }, false],
  ];
  for (const [name, run, signoff, passes] of cases) {
    assert.equal(gateDecision(run, signoff).result, passes, name);
    assert.equal(needsFixCheck(run), ['answered without a fix check', 'rollback requested, fix not checked', 'fix failed',
      'signed off', 'signed off on an earlier run'].includes(name), name);
  }
});

test('a refusal says what Sherlog found and the next step in its panel', () => {
  const words = (run) => gateDecision(run, null).errorMessage;
  assert.match(words(ANSWERED), /named checkout as the root cause.*request the rollback, then Verify the fix, or choose Resolve without the fix check/);
  assert.match(words({ ...ANSWERED, rollbackKey: 'INC-2' }), /click Verify the fix/);
  assert.match(words({ ...ANSWERED, rollbackKey: 'INC-2', fixCheck: { cleared: false } }), /still going after the rollback of checkout.*click Check again/);
});

test('the gate lets the transition through when storage cannot be read, and reads a sign-off only when it matters', async (t) => {
  t.mock.method(console, 'error', () => {});
  const broken = async () => { throw new Error('storage unavailable'); };
  assert.deepEqual(await checkResolve(broken, broken), { result: true });
  assert.deepEqual(await checkResolve(async () => ANSWERED, broken), { result: true });
  assert.equal(console.error.mock.callCount(), 2);
  let asked = 0;
  assert.deepEqual(await checkResolve(async () => null, async () => { asked += 1; }), { result: true });
  assert.equal(asked, 0);
  assert.equal((await checkResolve(async () => ANSWERED, async () => undefined)).result, false);
  assert.equal((await checkResolve(async () => ANSWERED, async () => SIGNED)).result, true);
});

test('a sign-off reason is a trimmed sentence, kept short', () => {
  assert.equal(cleanReason('  too short '), null);
  assert.equal(cleanReason(42), null);
  assert.equal(cleanReason('  Rolled back by hand  '), 'Rolled back by hand');
  assert.equal(cleanReason('x'.repeat(900)).length, 500);
});
