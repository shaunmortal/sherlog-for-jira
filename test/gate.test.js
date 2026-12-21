// The optional resolve gate's decision, from the stored run and any sign-off: it refuses only while Sherlog's answer
// from monitoring waits on its fix check, and lets everything else through, a storage failure included unless a Jira
// admin set it to fail closed. Under separation of duties a sign-off counts only when someone else resolves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkResolve, cleanReason, gateDecision, gateMode, needsFixCheck } from '../src/gate.js';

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
  // symptoms stopped but something else still abnormal: still held, and said as it is, not as "still going"
  const partly = words({ ...ANSWERED, rollbackKey: 'INC-2', fixCheck: { cleared: false, partly: true } });
  assert.match(partly, /^After the rollback of checkout, Sherlog's fix check found the outage's symptoms stopped but other readings still abnormal, so it has not verified the fix\. .*click Check again/);
  assert.doesNotMatch(partly, /still going/);
  // in a chain of rollbacks the rollback named is the one whose fix was checked, not the root cause first named
  const next = { ...ANSWERED, rollbackKey: 'INC-3', rollbackOf: 'cache', tried: [{ service: 'checkout', rollbackKey: 'INC-2' }] };
  assert.match(words({ ...next, fixCheck: { cleared: false, service: 'cache' } }), /^Sherlog's fix check found the outage still going after the rollback of cache\. /);
  assert.match(words({ ...next, fixCheck: { cleared: false, partly: true, service: 'cache' } }), /^After the rollback of cache, Sherlog's fix check found the outage's symptoms stopped /);
  assert.match(words(next), /^Sherlog named checkout as the root cause and has not seen a fix work yet\. .*click Verify the fix/);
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

// --- the stricter mode a Jira admin can turn on in settings -------------------------------------------------------

const STRICT = { gateFailsClosed: true, gateSeparateDuties: true };
const UNREADABLE = 'Sherlog could not read its record of this work item just now, and your Jira admin set its resolve gate '
  + 'to fail closed, so it stays open. Try again in a minute. If it keeps happening, a Jira admin can turn off "fail closed" '
  + 'in Sherlog settings.';
const SAME_PERSON = "This incident was signed off without Sherlog's fix check, and your Jira admin requires someone other "
  + 'than the person who signed off to resolve it. Ask a teammate to resolve it.';
const SIGNER_UNKNOWN = 'Sherlog cannot tell who signed off on this incident: Jira has no comment recording it. Your Jira admin '
  + 'requires someone other than the person who signed off to resolve it, so it stays open until Sherlog\'s fix check '
  + 'clears it, or a Jira admin turns off separation of duties in Sherlog settings.';

test('the stricter mode is off unless an admin turned each part on, as true', () => {
  for (const kept of [undefined, null, {}, { gateFailsClosed: 'yes', gateSeparateDuties: 1 }]) {
    assert.deepEqual(gateMode(kept), { failsClosed: false, separate: false });
  }
  assert.deepEqual(gateMode(STRICT), { failsClosed: true, separate: true });
  assert.deepEqual(gateMode({ gateFailsClosed: true }), { failsClosed: true, separate: false });
  assert.deepEqual(gateMode({ gateSeparateDuties: true }), { failsClosed: false, separate: true });
});

test('failing closed, a record that cannot be read keeps the work item open, with the next step, and is logged', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const failure = new Error('storage unavailable');
  const broken = async () => { throw failure; };
  const closed = { readMode: async () => ({ gateFailsClosed: true }) };
  const refusal = { result: false, errorMessage: UNREADABLE };
  assert.deepEqual(await checkResolve(broken, async () => null, closed), refusal); // the run
  assert.deepEqual(await checkResolve(async () => ANSWERED, broken, closed), refusal); // its sign-off
  assert.deepEqual(await checkResolve(async () => ANSWERED, async () => SIGNED, { ...closed, readMode: async () => STRICT, readSigner: broken, resolver: 'u2' }), refusal);
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments), Array(3).fill(['sherlog resolve gate kept the work item open after an error', failure]));
  // what can be read still decides: nothing to wait on goes through, and so does a sign-off
  assert.deepEqual(await checkResolve(async () => null, broken, closed), { result: true });
  assert.deepEqual(await checkResolve(async () => ANSWERED, async () => SIGNED, closed), { result: true });
  assert.equal(logged.mock.callCount(), 3);
});

test('settings that cannot be read are the defaults: the gate cannot know it was asked to fail closed, so it fails open', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const failure = new Error('storage unavailable');
  const broken = async () => { throw failure; };
  assert.deepEqual(await checkResolve(broken, broken, { readMode: broken }), { result: true });
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments), [['sherlog resolve gate could not read its settings, so it fails open', failure],
    ['sherlog resolve gate let the transition through after an error', failure]]);
  assert.equal((await checkResolve(async () => ANSWERED, async () => null, { readMode: broken })).result, false); // still the gate
});

test('under separation of duties a sign-off counts only when Jira says someone else signed it, and who is resolving', async () => {
  const asked = [];
  const strict = (signer, resolver) => ({ readMode: async () => STRICT, readSigner: async (s) => { asked.push(s); return signer; }, resolver });
  const decide = async (signer, resolver, signoff = SIGNED) => checkResolve(async () => ANSWERED, async () => signoff, strict(signer, resolver));
  assert.deepEqual(await decide('signer', 'resolver'), { result: true });
  assert.deepEqual(asked, [SIGNED]); // Jira is asked about this sign-off
  assert.deepEqual(await decide('same', 'same'), { result: false, errorMessage: SAME_PERSON });
  assert.deepEqual(await decide('signer', undefined), { result: false, errorMessage: SAME_PERSON }); // Jira did not say who resolves
  assert.deepEqual(await decide(null, 'resolver'), { result: false, errorMessage: SIGNER_UNKNOWN }); // its comment is gone
  asked.length = 0;
  // no sign-off on this run: the refusal as ever, and nobody is asked who signed
  assert.match((await decide('signer', 'resolver', { ...SIGNED, requestId: 'R0' })).errorMessage, /named checkout as the root cause/);
  assert.equal((await decide('signer', 'resolver', null)).result, false);
  // the fix verified: no sign-off needed, so nobody is asked either
  assert.deepEqual(await checkResolve(async () => ({ ...ANSWERED, rollbackKey: 'INC-2', fixCheck: { cleared: true } }), async () => SIGNED, strict('same', 'same')), { result: true });
  assert.deepEqual(asked, []);
  // turned off, the person who signed off may resolve, and Jira is not asked
  const lenient = { readMode: async () => ({ gateFailsClosed: true }), readSigner: async (s) => { asked.push(s); return 'same'; }, resolver: 'same' };
  assert.deepEqual(await checkResolve(async () => ANSWERED, async () => SIGNED, lenient), { result: true });
  assert.deepEqual(asked, []);
  // the decision alone: separation of duties is only about a sign-off that counts
  assert.deepEqual(gateDecision(ANSWERED, SIGNED, { signer: 'a', resolver: 'b' }), { result: true });
  assert.deepEqual(gateDecision(ANSWERED, SIGNED, { signer: 'a', resolver: 'a' }), { result: false, errorMessage: SAME_PERSON });
  assert.deepEqual(gateDecision(ANSWERED, SIGNED, null), { result: true });
});
