// The incident loop under a verdict, rendered as Forge renders it: the one next step (src/frontend/next-step.jsx:
// request a rollback, verify the fix, write the review), resolving without the fix check (signoff.jsx) and the
// earlier incidents with the same root cause (seen-before.jsx), each resolver answered as src/index.js answers it. Each component is hosted as the panel hosts it, with the run in state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useState } from 'react';
import { DONE, FROM_MONITORING, answer, calls, component, h, mount, settle } from './ui-render.js';
import { asSpaces } from '../src/confluence.js';

const { NextStep } = component('next-step');
const { SignOff } = component('signoff');
const { SeenBefore } = component('seen-before');

/** The panel's part: the run in its state, and `onChange` replacing it. */
function Host({ part, run: first }) {
  const [run, setRun] = useState(first);
  return h(part, { run, onChange: setRun });
}
const show = (part, run) => mount(h(Host, { part, run }));

const REQUESTED = { ...FROM_MONITORING, rollbackKey: 'OPS-42' };
const fixCheck = (cleared) => ({ at: Date.now(), cleared, service: 'payment', method: 'monitoring',
  stillAbnormal: cleared ? [] : ['payment error_rate'] });
const SPACES = { spaces: asSpaces([{ id: 98305, key: 'OPS', name: 'Operations', type: 'global' },
  { id: 131073, key: '~5b10a2844c20165700ede21g', name: 'Ada Lovelace', type: 'personal' }]) };

const LINE = ['Root cause: payment', 'Very likely']; // the verdict's one line, before its button
const PICK = 'Pick the Confluence space for the review'; // the picker's words while it is empty
const PICK_FIRST = 'Pick a space above to write the review.'; // why the button waits, said beside it

const HOW_SURE = 'Show how sure, and from what';
const QUIET = ['Skip to the post-incident review', 'Resolve without the fix check']; // one row, under how sure
const NO_SIGNOFF = { 'signoff:get': { signoff: null } };

test('after a verified answer from monitoring the next step is a rollback request; filing it moves on to the fix check', async () => {
  answer({ ...NO_SIGNOFF, rollback: { key: 'OPS-42', type: 'Change' } });
  const step = await show(NextStep, FROM_MONITORING);
  assert.deepEqual(step.decision(), [...LINE, 'Request a rollback']); // the step's button is the line's
  assert.match(step.text(), /^This files a request to roll back payment through your change process, with the evidence\. Sherlog changes nothing itself: a person approves\.$/m);
  assert.deepEqual(step.buttons(), ['Request a rollback', HOW_SURE, ...QUIET]);
  assert.deepEqual(step.primaries(), ['Request a rollback']);
  await step.click('Request a rollback');
  assert.deepEqual(step.decision(), [...LINE, 'Verify the fix']);
  assert.match(step.text(), /^Rollback requested: OPS-42, linked to this incident\.$/m);
  assert.equal(step.all('Link')[0].props.href, '/browse/OPS-42');
  assert.match(step.text(), /^Sherlog also checks by itself when OPS-42 is moved to a done status\./m);
  assert.deepEqual(step.buttons(), ['Verify the fix', HOW_SURE, ...QUIET]);
  assert.deepEqual(step.primaries(), ['Verify the fix']);
});

test('a step that takes seconds keeps what the person did meanwhile: the rollback filed, their word on the verdict stays', async () => {
  let filed;
  answer({ ...NO_SIGNOFF, rollback: () => new Promise((resolve) => { filed = resolve; }) });
  let change;
  function Late() {
    const [run, setRun] = useState(FROM_MONITORING);
    change = setRun;
    return h(NextStep, { run, onChange: setRun });
  }
  const step = await mount(h(Late));
  const clicked = step.click('Request a rollback'); // on its way
  await settle();
  change((was) => ({ ...was, feedback: { right: true, cause: null } })); // "Yes, that was the cause", saved meanwhile
  await settle();
  filed({ key: 'OPS-42', type: 'Change' });
  await clicked;
  let kept;
  change((was) => { kept = was; return was; });
  await settle();
  assert.deepEqual([kept.rollbackKey, kept.feedback], ['OPS-42', { right: true, cause: null }]);
});

test('the quiet actions share one row: skip to the review, and resolve without the fix check, whose form opens under it', async () => {
  answer(NO_SIGNOFF);
  const step = await show(NextStep, FROM_MONITORING);
  assert.deepEqual(step.rowOf(QUIET[0]), QUIET.map((label) => [label, 'subtle']));
  await step.click('Resolve without the fix check');
  assert.deepEqual(step.rowOf(QUIET[0]), [[QUIET[0], 'subtle']], 'the skip stays in its row');
  const words = step.text().split('\n');
  assert.equal(words[words.indexOf(QUIET[0]) + 1], 'Resolve without the fix check'); // the form's heading, under the row
  assert.equal(step.headings().at(-1), 'Resolve without the fix check');
});

test('once the rollback is requested, the panel says what fixed will look like, as signed; after the fix check, the check says how it went', async () => {
  const expected = [{ service: 'payment', metric: 'error_rate', healthy: 0.00208, now: 0.375, limit: 0.0091 },
    { service: 'checkout', metric: 'error_rate', healthy: 0.0138, now: 0.125, limit: 0.0233 }];
  const SIGNED = "Signed before the rollback (entry 3 of the incident's record), what fixed will look like: payment error rate under 0.91%; checkout error rate under 2.33%.";
  answer({ ...NO_SIGNOFF, rollback: { key: 'OPS-42', type: 'Change', expected, expectedEntry: 3 } });
  const step = await show(NextStep, FROM_MONITORING);
  assert.ok(!step.text().includes('what fixed will look like'));
  await step.click('Request a rollback'); // the reply carries what was written down
  assert.ok(step.text().split('\n').includes(SIGNED), step.text());
  const kept = await show(NextStep, { ...REQUESTED, expected, expectedEntry: 3 }); // and so does the run, when the panel is opened later
  assert.ok(kept.text().split('\n').includes(SIGNED));
  const unsigned = await show(NextStep, { ...REQUESTED, expected }); // the record's entry was not written: written, never called signed
  assert.ok(unsigned.text().split('\n').includes('Written before the rollback, what fixed will look like: payment error rate under 0.91%; checkout error rate under 2.33%.'));
  const none = await show(NextStep, REQUESTED); // a request filed before this, or whose readings could not be read
  assert.ok(!none.text().includes('what fixed will look like'));
  // after the check its own line says how each reading went, so the promise is not said twice
  const checked = await show(NextStep, { ...REQUESTED, expected, expectedEntry: 3,
    fixCheck: { ...fixCheck(true), expected: expected.map((r) => ({ ...r, now: r.healthy, back: true })), expectedEntry: 3 } });
  assert.ok(!checked.text().includes(SIGNED));
  assert.match(checked.text(), /Signed before the rollback \(entry 3 of the incident's record\): 2 readings had to come back under their limits, and 2 of 2 did \(payment error rate is 0\.208%, limit 0\.91%; checkout error rate is 1\.38%, limit 2\.33%\)\./);
});

test('a demo incident offers to replay a wrong rollback, and shows what the fix check says of it; a real one does not', async () => {
  const REPLAY = 'Demo: replay a wrong rollback';
  const whatIf = { cleared: false, service: 'checkout', method: 'replay', stillAbnormal: ['checkout error_rate', 'payment error_rate'],
    next: { back: false, next: 'payment', explains: 2, of: 2 } };
  answer({ ...NO_SIGNOFF, wrongRollback: { whatIf } });
  const real = await show(NextStep, FROM_MONITORING);
  assert.ok(!real.text().includes(REPLAY));
  const step = await show(NextStep, { ...FROM_MONITORING, demo: true });
  assert.deepEqual(step.rowOf(QUIET[0]).map(([label]) => label), [QUIET[0], REPLAY, QUIET[1]]);
  await step.click(REPLAY);
  assert.deepEqual(step.messages(), [{ title: 'Demo: had checkout been rolled back instead', appearance: 'information',
    text: 'Demo store: Sherlog replayed the outage with checkout rolled back, and it went on (checkout error rate, payment error rate). The fix did not work. '
      + "What the rollback showed: checkout is still abnormal, and so is payment, which it calls: checkout's trouble may come from payment. Look next at payment: "
      + "it accounts for 2 of the 2 services still abnormal.A replay on the demo store, to show what a rollback of the wrong service looks like. It is not this "
      + "incident's fix check, and nothing is kept." }]); // two paragraphs, read here as one run of text
  assert.deepEqual(step.decision(), [...LINE, 'Request a rollback']); // the incident's own next step is as it was
  // a replay that cannot be run says why
  answer({ ...NO_SIGNOFF, wrongRollback: { error: 'This outage reached no service but payment, so there is no other one to roll back.' } });
  const alone = await show(NextStep, { ...FROM_MONITORING, demo: true });
  await alone.click(REPLAY);
  assert.match(alone.text(), /^This outage reached no service but payment, so there is no other one to roll back\.$/m);
});

test('a rollback request Jira refuses says why and the step stays; a call that fails says to try again', async () => {
  answer({ ...NO_SIGNOFF, rollback: { error: 'You cannot create work items in OPS, so the request could not be filed.' } });
  const step = await show(NextStep, FROM_MONITORING);
  await step.click('Request a rollback');
  assert.deepEqual(step.decision(), [...LINE, 'Request a rollback']);
  assert.match(step.text(), /^You cannot create work items in OPS, so the request could not be filed\.$/m);

  answer({ ...NO_SIGNOFF, rollback: () => { throw new Error('There was an error invoking the function'); } });
  await step.click('Request a rollback');
  assert.match(step.text(), /^The request could not be filed\. Try again in a minute\.$/m);
});

test('a fix that worked is shown verified, and the next step is the review', async () => {
  answer({ ...NO_SIGNOFF, verifyFix: { fixCheck: fixCheck(true), reading: FROM_MONITORING.reading }, spaces: SPACES });
  const step = await show(NextStep, REQUESTED);
  assert.match(step.text(), /^When the rollback is done, Sherlog reads your monitoring again and checks whether the outage stopped\.$/m);
  await step.click('Verify the fix');
  assert.deepEqual(step.messages(), [{ title: 'The fix is verified', appearance: 'success',
    text: 'After the team rolled back payment, every reading is back to normal: the fix worked.' }]);
  assert.deepEqual(step.decision(), LINE);
  assert.deepEqual(step.primaries(), ['Write the review']);
});

test('a fix that did not clear it is a warning, and the fix can be checked again', async () => {
  answer({ ...NO_SIGNOFF, verifyFix: { fixCheck: fixCheck(false), reading: FROM_MONITORING.reading } });
  const step = await show(NextStep, REQUESTED);
  await step.click('Verify the fix');
  assert.deepEqual(step.messages(), [{ title: 'The fix did not clear it', appearance: 'warning',
    text: 'After the team rolled back payment, still abnormal: payment error rate. The fix did not clear it.' }]);
  assert.deepEqual(step.decision(), [...LINE, 'Check again']);
});

test('a rollback that did not stop the outage shows what it proved and where to look next, in the same warning', async () => {
  const failed = { ...fixCheck(false), stillAbnormal: ['payment error_rate', 'ledger error_rate'], next: { back: false, next: 'ledger', explains: 2, of: 2 } };
  answer({ ...NO_SIGNOFF, verifyFix: { fixCheck: failed, reading: FROM_MONITORING.reading } });
  const step = await show(NextStep, REQUESTED);
  await step.click('Verify the fix');
  assert.deepEqual(step.messages(), [{ title: 'The fix did not clear it', appearance: 'warning',
    text: 'After the team rolled back payment, still abnormal: payment error rate, ledger error rate. The fix did not clear it. What the rollback showed: '
      + "payment is still abnormal, and so is ledger, which it calls: payment's trouble may come from ledger. Look next at ledger: it accounts for 2 of "
      + 'the 2 services still abnormal.' }]);
  // where the check says to look next is one click away: that request is the step now, and checking again stays beside it
  assert.deepEqual(step.decision(), [...LINE, 'Request a rollback of ledger', 'Check again']);
  assert.deepEqual(step.primaries(), ['Request a rollback of ledger']);
  assert.match(step.text(), /^The rollback of payment did not stop the outage\. One click files the next request, for ledger, where its fix check says to look\.$/m);
  // the list of what fixed will look like is spoken of only when one was written at the first request
  const listed = await show(NextStep, { ...REQUESTED, fixCheck: failed, expected: [{ service: 'payment', metric: 'error_rate', healthy: 0.01, limit: 0.05, was: 0.4 }] });
  assert.match(listed.text(), /where its fix check says to look; what fixed will look like was written before the first rollback, and still stands\.$/m);
});

test('after a rollback that did not stop the outage, one click files the next request: the first stays listed, and the fix check starts over', async () => {
  const next = { back: false, next: 'ledger', explains: 2, of: 2 };
  const failed = { ...fixCheck(false), stillAbnormal: ['payment error_rate', 'ledger error_rate'], next };
  const tried = [{ service: 'payment', rollbackKey: 'OPS-42', next }];
  answer({ ...NO_SIGNOFF, rollback: { key: 'OPS-43', type: 'Change', service: 'ledger', tried },
    verifyFix: { fixCheck: { ...fixCheck(true), service: 'ledger', tried: ['payment'], named: 'payment' } } });
  const step = await show(NextStep, { ...REQUESTED, fixCheck: failed });
  await step.click('Request a rollback of ledger');
  assert.deepEqual(calls.find((c) => c.key === 'rollback').payload, { next: true, shown: REQUESTED.requestId });
  assert.deepEqual(step.messages(), []); // the first rollback's check is no longer this incident's fix check
  assert.deepEqual(step.decision(), [...LINE, 'Verify the fix']);
  assert.match(step.text(), /^Rolled back first: payment \(OPS-42\)\. The outage went on\.$/m);
  assert.match(step.text(), /^Rollback of ledger requested: OPS-43, linked to this incident\.$/m);
  assert.deepEqual(step.all('Link').slice(0, 2).map((l) => l.props.href), ['/browse/OPS-42', '/browse/OPS-43']);
  assert.match(step.text(), /^Sherlog also checks by itself when OPS-43 is moved to a done status\./m);
  await step.click('Verify the fix');
  // the rollback that worked was not of the service Sherlog named, and Sherlog says so of itself
  assert.deepEqual(step.messages(), [{ title: 'The fix is verified', appearance: 'success',
    text: 'After the team rolled back ledger, every reading is back to normal: the fix worked. Rolled back before it, and the outage went on: payment. '
      + 'Sherlog had named payment as the root cause: this fix check counts that answer as wrong.' }]);
  // a request Jira refuses says why, and the failed check stays
  answer({ ...NO_SIGNOFF, rollback: { error: 'Jira refused the request (403).' } });
  const refused = await show(NextStep, { ...REQUESTED, fixCheck: failed });
  await refused.click('Request a rollback of ledger');
  assert.match(refused.text(), /^Jira refused the request \(403\)\.$/m);
  assert.equal(refused.messages().length, 1);
  // nothing more to ask for once that service was rolled back too, or after three requests
  const again = await show(NextStep, { ...REQUESTED, rollbackKey: 'OPS-43', rollbackOf: 'ledger', tried,
    fixCheck: { ...failed, service: 'ledger', next: { back: false, next: 'payment', explains: 1, of: 2 } } });
  assert.deepEqual(again.decision(), [...LINE, 'Check again']);
});

test("a demo incident's replayed wrong rollback can be filed for real, to follow the loop: only before any request", async () => {
  const REPLAY = 'Demo: replay a wrong rollback';
  const FILE = 'Demo: roll back checkout first, for real';
  const whatIf = { cleared: false, service: 'checkout', method: 'replay', stillAbnormal: ['checkout error_rate', 'payment error_rate'],
    next: { back: false, next: 'payment', explains: 2, of: 2 } };
  const demo = { ...FROM_MONITORING, demo: true, verdict: { ...FROM_MONITORING.verdict, blast: { abnormal: ['payment', 'checkout'], explained: ['payment', 'checkout'] } } };
  answer({ ...NO_SIGNOFF, wrongRollback: { whatIf }, rollback: { key: 'OPS-42', type: 'Task', service: 'checkout' } });
  const step = await show(NextStep, demo);
  assert.ok(!step.buttons().includes(FILE)); // offered with the replay it files, never before it
  await step.click(REPLAY);
  assert.ok(step.buttons().includes(FILE));
  assert.match(step.text(), /Files this wrong rollback on the demo incident, to follow the loop: the fix check, where to look next, and the next request\./);
  await step.click(FILE);
  assert.deepEqual(calls.find((c) => c.key === 'rollback').payload, { wrongFirst: true, shown: FROM_MONITORING.requestId });
  assert.deepEqual(step.messages(), []); // the replay's message goes: the rollback is the incident's own now
  assert.deepEqual(step.decision(), [...LINE, 'Verify the fix']);
  assert.match(step.text(), /^Rollback of checkout requested: OPS-42, linked to this incident\.$/m);
  assert.ok(!step.buttons().includes(FILE));
  // once a rollback was requested the replay keeps nothing, as before, and offers no filing
  const requested = await show(NextStep, { ...demo, rollbackKey: 'OPS-41' });
  await requested.click(REPLAY);
  assert.equal(requested.messages().length, 1);
  assert.ok(!requested.buttons().includes(FILE));
});

test("a fix check that finds the outage's symptoms stopped says so, names what is still abnormal elsewhere, and can be checked again", async () => {
  const partly = { ...fixCheck(false), partly: true, stillAbnormal: ['cache memory', 'cache cpu'] };
  answer({ ...NO_SIGNOFF, verifyFix: { fixCheck: partly, reading: FROM_MONITORING.reading } });
  const step = await show(NextStep, REQUESTED);
  await step.click('Verify the fix');
  assert.deepEqual(step.messages(), [{ title: "The outage's symptoms stopped", appearance: 'information',
    text: "After the team rolled back payment, the outage's symptoms stopped and payment is back to normal: no latency or "
      + 'error rate is abnormal. Still abnormal elsewhere: cache memory, cache CPU. Check those before resolving.' }]);
  // not a verified fix: the step stays the fix check, and resolving without it is still offered
  assert.deepEqual(step.decision(), [...LINE, 'Check again']);
  assert.deepEqual(step.buttons(), ['Check again', HOW_SURE, ...QUIET]);
});

test('the review is written in the Confluence space the person picks, then linked', async () => {
  const url = 'https://acme.atlassian.net/wiki/spaces/OPS/pages/98411';
  answer({ spaces: SPACES, pir: { url } });
  const step = await show(NextStep, { ...REQUESTED, fixCheck: fixCheck(true) });
  // the field that enables the button comes first, then the button: never a disabled button above what enables it
  assert.deepEqual(step.decision(), LINE);
  const words = step.text().split('\n');
  assert.deepEqual(words.slice(words.indexOf('Confluence space'), words.indexOf('Confluence space') + 2), ['Confluence space', 'Write the review']);
  assert.ok(words.indexOf('Write the review') > words.indexOf('Sherlog writes the post-incident review from this investigation into a Confluence space you pick, and links it here.'));
  assert.deepEqual(step.options('Confluence space'), ['Operations (OPS)', 'Your personal space (personal)']);
  // two spaces and none used before on this site: the picker says what to pick, and the button why it waits
  const [picker] = step.all('Select');
  assert.equal(picker.props.placeholder, PICK);
  assert.equal(picker.props.value, null);
  assert.ok(step.isDisabled('Write the review'), 'nothing is written before a space is picked');
  assert.deepEqual(step.rowOf('Write the review'), [['Write the review', 'primary']]);
  assert.equal(words[words.indexOf('Write the review') + 1], PICK_FIRST);
  await step.choose('Confluence space', '98305');
  assert.equal(step.all('Select')[0].props.value.label, 'Operations (OPS)');
  assert.ok(!step.text().includes(PICK_FIRST), 'nothing to explain once a space is picked');
  await step.click('Write the review');
  assert.deepEqual(calls.find((c) => c.key === 'pir').payload, { spaceId: '98305', shown: FROM_MONITORING.requestId });
  assert.deepEqual(step.decision(), LINE); // nothing left to do: the line keeps the verdict, with no button
  assert.deepEqual(step.primaries(), []);
  const [review] = step.all('Link');
  assert.equal(review.props.href, url);
  assert.match(step.text(), /^Open the post-incident review in Confluence$/m);
});

test("the space this site's last review went to is picked already, so the review is one click", async () => {
  answer({ spaces: { ...SPACES, last: '131073' }, pir: { url: 'https://acme.atlassian.net/wiki/spaces/~ada/pages/7' } });
  const step = await show(NextStep, DONE);
  assert.equal(step.all('Select')[0].props.value.label, 'Your personal space (personal)');
  assert.ok(!step.isDisabled('Write the review'));
  assert.ok(!step.text().includes(PICK_FIRST));
  await step.click('Write the review');
  assert.deepEqual(calls.find((c) => c.key === 'pir').payload, { spaceId: '131073', shown: DONE.requestId });
});

test('the only space there is is picked already; a last space the person cannot see is not', async () => {
  answer({ spaces: { spaces: SPACES.spaces.slice(0, 1) } });
  const only = await show(NextStep, DONE);
  assert.equal(only.all('Select')[0].props.value.label, 'Operations (OPS)');
  assert.ok(!only.isDisabled('Write the review'));
  answer({ spaces: { ...SPACES, last: '424242' } }); // a space since deleted, or one this person cannot see
  const unseen = await show(NextStep, DONE);
  assert.equal(unseen.all('Select')[0].props.value, null);
  assert.ok(unseen.isDisabled('Write the review'));
  assert.ok(unseen.text().includes(PICK_FIRST));
});

test('without Sherlog in Confluence the review step says how to get it', async () => {
  answer({ spaces: { error: 'Install Sherlog in Confluence on this site, and the review can be written there.' } });
  const step = await show(NextStep, DONE); // a sample's verdict: no rollback of anyone's system, straight to the review
  assert.deepEqual(step.decision(), ['Root cause: cache', 'Very likely']); // no button: there is nowhere to write it
  assert.match(step.text(), /^Install Sherlog in Confluence on this site, and the review can be written there\.$/m);
  assert.deepEqual(step.buttons(), [HOW_SURE]); // nothing to skip, and a sample's verdict waits on no fix check
});

test('a team that will not roll back skips straight to the review', async () => {
  answer({ ...NO_SIGNOFF, spaces: SPACES });
  const step = await show(NextStep, FROM_MONITORING);
  await step.click('Skip to the post-incident review');
  assert.deepEqual(step.decision(), LINE);
  assert.deepEqual(step.primaries(), ['Write the review']);
  assert.ok(!step.buttons().includes('Skip to the post-incident review'));
});

test('nothing to sign off unless Sherlog waits on a fix check, and nobody is asked', async () => {
  answer({});
  const nothing = await show(SignOff, DONE);
  assert.deepEqual(nothing.root.children, []);
  assert.deepEqual(calls, []);
});

test('while resolving waits on the fix check, a person can sign off instead, with a reason of a sentence', async () => {
  const reason = 'Payment was rolled back by hand and every reading is normal.';
  answer({ 'signoff:get': { signoff: null },
    signoff: (p) => ({ signoff: { by: 'Ada Lovelace', at: Date.UTC(2026, 11, 5, 10), reason: p.reason, requestId: FROM_MONITORING.requestId } }) });
  const signOff = await show(SignOff, FROM_MONITORING);
  assert.deepEqual(signOff.buttons(), ['Resolve without the fix check']);
  await signOff.click('Resolve without the fix check');
  assert.deepEqual(signOff.headings(), ['Resolve without the fix check']);
  assert.ok(signOff.isDisabled('Sign off'));
  await signOff.type('Why resolve without it?', 'too short');
  assert.ok(signOff.isDisabled('Sign off'), 'under 10 characters is not a reason');
  await signOff.type('Why resolve without it?', reason);
  assert.ok(!signOff.isDisabled('Sign off'));
  await signOff.click('Sign off');
  assert.deepEqual(calls.find((c) => c.key === 'signoff').payload, { reason, shown: FROM_MONITORING.requestId });
  assert.deepEqual(signOff.messages(), [{ title: 'Signed off without the fix check', appearance: 'information',
    text: `Ada Lovelace, ${new Date(Date.UTC(2026, 11, 5, 10)).toLocaleString()}: “${reason}”` }]);
});

test('a sign-off already given on this run is shown at once', async () => {
  answer({ 'signoff:get': { signoff: { by: null, at: Date.UTC(2026, 11, 5, 10), reason: 'Rolled back by hand.', requestId: FROM_MONITORING.requestId } } });
  const signOff = await show(SignOff, FROM_MONITORING);
  assert.deepEqual(signOff.messages().map((m) => m.text), [`Someone, ${new Date(Date.UTC(2026, 11, 5, 10)).toLocaleString()}: “Rolled back by hand.”`]);
  assert.deepEqual(signOff.buttons(), []);
});

test('where the admin requires someone else to resolve after a sign-off, the panel says so before and after signing', async () => {
  const reason = 'Payment was rolled back by hand and every reading is normal.';
  answer({ 'signoff:get': { signoff: null, separate: true },
    signoff: (p) => ({ signoff: { by: 'Ada Lovelace', at: Date.UTC(2026, 11, 5, 10), reason: p.reason, requestId: FROM_MONITORING.requestId } }) });
  const signOff = await show(SignOff, FROM_MONITORING);
  await signOff.click('Resolve without the fix check');
  assert.match(signOff.text(), /^Someone other than you must then resolve it: your Jira admin requires it\.$/m);
  await signOff.type('Why resolve without it?', reason);
  await signOff.click('Sign off');
  assert.deepEqual(signOff.messages().map((m) => m.title), ['Signed off without the fix check']);
  assert.match(signOff.text(), /^Someone other than the person who signed off must resolve it: your Jira admin requires it\.$/m);
  assert.doesNotMatch(signOff.text(), /Someone other than you/);
});

test('a sign-off Jira refuses says why, and can be tried again', async () => {
  answer({ 'signoff:get': { signoff: null }, signoff: { error: 'Jira refused the comment (403), so the sign-off was not saved.' } });
  const signOff = await show(SignOff, FROM_MONITORING);
  await signOff.click('Resolve without the fix check');
  await signOff.type('Why resolve without it?', 'Rolled back by hand, all normal.');
  await signOff.click('Sign off');
  assert.match(signOff.text(), /^Jira refused the comment \(403\), so the sign-off was not saved\.$/m);
  assert.ok(!signOff.isDisabled('Sign off'));
  assert.deepEqual(signOff.messages(), []);
});

// --- seen before: earlier incidents with the same root cause ----------------------------------------------------

const EARLIER = [
  { issueKey: 'OPS-7', summary: 'Orders failing', at: Date.UTC(2026, 11, 1, 9, 30), service: 'payment', answered: true,
    metric: 'error_rate', sameReading: true, fixHeld: true, review: 'https://x.atlassian.net/wiki/spaces/OPS/pages/7' },
  { issueKey: 'OPS-5', summary: 'Checkout errors', at: Date.UTC(2026, 10, 24, 18, 0), service: 'payment', answered: true,
    metric: 'error_rate', sameReading: true, fixHeld: false, review: null, pointedAt: 'cache' },
  { issueKey: 'OPS-3', summary: 'Slow orders', at: Date.UTC(2026, 10, 20, 14, 5), service: 'payment', answered: false,
    metric: 'latency_ms', sameReading: false, fixHeld: null, review: null },
];
const SEEN = { service: 'payment', metric: 'error_rate', sameReading: false, more: 2, matches: EARLIER };
const when = (m) => new Date(m.at).toLocaleString();

test('seen before: each earlier incident a link, with its cause and reading, whether its fix held, its review, and how many more', async () => {
  answer({ seenBefore: SEEN });
  const seen = await mount(h(SeenBefore, { run: FROM_MONITORING }));
  assert.deepEqual(seen.text().split('\n'), [
    'Seen before: payment, 5 earlier incidents',
    'OPS-7', `Orders failing · ${when(EARLIER[0])} · root cause payment's error rate`, 'Fix verified', 'Its review',
    'OPS-5', `Checkout errors · ${when(EARLIER[1])} · root cause payment's error rate`, 'Fix did not clear it',
    'Its fix check said to look next at cache.',
    'OPS-3', `Slow orders · ${when(EARLIER[2])} · first suspect payment's latency`, 'Fix not checked',
    'And 2 more.',
  ]);
  assert.deepEqual(seen.all('Link').map((l) => l.props.href),
    ['/browse/OPS-7', 'https://x.atlassian.net/wiki/spaces/OPS/pages/7', '/browse/OPS-5', '/browse/OPS-3']);
  assert.deepEqual(seen.all('Lozenge').map((l) => l.props.appearance), ['success', 'removed', 'default']);
  assert.deepEqual(calls.map((c) => c.key), ['seenBefore']);
});

test("seen before names the reading when every earlier incident shared it; with none, or no answer, it shows nothing", async () => {
  answer({ seenBefore: { ...SEEN, sameReading: true, more: 0, matches: EARLIER.slice(0, 1) } });
  assert.equal((await mount(h(SeenBefore, { run: FROM_MONITORING }))).text().split('\n')[0], "Seen before: payment's error rate, 1 earlier incident");
  for (const reply of [{ ...SEEN, matches: [], more: 0 }, null, () => { throw new Error('Function timed out'); }]) {
    answer({ seenBefore: reply });
    assert.deepEqual((await mount(h(SeenBefore, { run: FROM_MONITORING }))).root.children, []);
  }
});
