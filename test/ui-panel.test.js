// The issue panel (src/frontend/panel.jsx, with verdict.jsx and evidence.jsx inside it) rendered as Forge renders it,
// each resolver answered as src/index.js answers it: what a person sees for a verdict, a hand-over, a run in
// progress and an error, and what their clicks send.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { DEPLOYED, DONE, FAILED, FROM_MONITORING, HANDED, PANEL_OPENS, QUIET, RUNNING, answer, calls, openPage, settle, textOf } from './ui-render.js';
import { LATE_RECORD, QUIET_RECORD } from '../src/frontend/verdict-words.js';
import { OUTSIDE_RECORD } from '../src/calibration.js';
import { cleanFeedback } from '../src/feedback.js';
import { slim } from '../src/dashboard.js';
import { windowEnd } from '../src/settings.js';

const POLL_MS = 3000;
const TRY_DEMO = 'Try Sherlog on a demo';

// no real interval ever runs: a run in progress polls on the mocked clock, ticked by the test that needs it
beforeEach(() => mock.timers.enable({ apis: ['setInterval'] }));
afterEach(() => mock.timers.reset());

/** The panel opened on a finished run, checked to open with the verdict's one line: the panel, and that line. */
async function verdictOf(run, more = {}) {
  answer({ ...PANEL_OPENS, get: run, spaces: { spaces: [] }, 'signoff:get': { signoff: null }, ...more });
  const panel = await openPage('panel');
  const line = panel.decision();
  assert.deepEqual(panel.text().split('\n').slice(0, line.length), line, 'the one line opens the panel');
  return { panel, line };
}

const HOW_SURE = 'Show how sure, and from what';
const HIDE_HOW_SURE = 'Hide how sure, and from what';
// the evidence in one line under the verdict's, every figure from the run: DONE's and FROM_MONITORING's
const DONE_EVIDENCE = "Latency of cache went from about 2.03 ms when healthy to 402 ms just after the alarm; 2 of Sherlog's 3 read-only calls show it abnormal, each checked by plain code.";
const PAYMENT_EVIDENCE = "Error rate of payment went from about 0.2% when healthy to 31% just after the alarm; 1 of Sherlog's 2 read-only calls shows it abnormal, checked by plain code.";

test('a finished verdict opens with one line and the checks it passed; what how sure has meant on benchmark outages is one click away', async () => {
  const { panel, line } = await verdictOf(DONE);
  // a sample is nobody's system to roll back, so the review is its next step: its button waits under the space picker
  assert.deepEqual(line, ['Root cause: cache', 'Very likely']);
  assert.deepEqual(panel.primaries(), ['Write the review']);
  assert.equal(panel.headings()[0], 'Root cause: cache');
  // the evidence leads, in one plain line under the verdict's; the chart of the reading stays in the Why tab alone
  assert.equal(panel.text().split('\n')[line.length], DONE_EVIDENCE);
  assert.equal(panel.all('LineChart').length, 1);
  assert.ok(panel.within(panel.all('TabPanel')[0]).all('LineChart').length === 1);
  assert.deepEqual(panel.lozenges().slice(0, 3), ['Very likely', '✓ Evidence checked by code', '✓ Explains all 4 abnormal services']);
  const calibration = 'Very likely: when Sherlog was this sure, it was right 165 times in 167 (on 252 benchmark outages).';
  assert.ok(!panel.text().includes(calibration));
  await panel.click(HOW_SURE);
  const words = panel.text().split('\n');
  assert.deepEqual(words.slice(words.indexOf(HIDE_HOW_SURE), words.indexOf(HIDE_HOW_SURE) + 3),
    [HIDE_HOW_SURE, calibration, 'Sherlog investigation of a sample outage: an online shop where checkout is slow.']);
  assert.deepEqual(panel.texts('Tab'), ['Why', 'Ruled out', 'Evidence', 'Drafts']);
  // the controls to start again wait behind one quiet button, so the verdict is not followed by a wall of them
  assert.ok(panel.buttons().includes('Investigate again, try a demo'));
  assert.ok(!panel.headings().includes('Investigate this incident'));
  assert.match(panel.text(), /Also added to this issue as an internal comment\./);
});

test("the verdict's tabs: why, what was ruled out and why, the read-only calls, and the drafts", async () => {
  answer({ ...PANEL_OPENS, get: DONE, spaces: { spaces: [] } });
  const panel = await openPage('panel');
  const [why, ruledOut, evidence, drafts] = panel.all('TabPanel').map(panel.within);

  // the outage as it showed first, then why its root cause
  assert.deepEqual(why.text().split('\n').slice(0, 2), [
    'The outage: the latency of checkout went from about 143 ms when healthy to 553 ms just after the alarm; cart, checkout and frontend were abnormal as well as cache.',
    `Why cache: ${DONE.verdict.causes[0].reason}`,
  ]);
  assert.match(why.text(), /^Latency of cache \(ms\)$/m); // the chart's title
  assert.match(why.text(), /^Latency of cache was about 2\.03 ms when healthy and 402 ms just after the alarm, when Sherlog read it\. By the end of the incident's 10 minutes it was about 402 ms\.$/m);
  const [chart] = why.all('LineChart');
  assert.deepEqual(chart.props.data.filter((row) => row.when !== 'During the incident'), [{ minute: '7:55', value: 402, when: 'Just after the alarm' }]);
  assert.match(why.text(), /^The first look: Plain rules, with no AI, put cache first\. Claude agreed/m);

  assert.deepEqual(ruledOut.texts('Code'), ['cart', 'checkout']);
  assert.deepEqual(ruledOut.lozenges(), ['Affected by cache', 'Affected by cache']);
  assert.match(ruledOut.text(), /^It calls cache \(through cart\), so its latency can come from cache$/m);

  // one plain line above the table sums it up
  assert.equal(evidence.text().split('\n')[0], 'Sherlog made 3 read-only calls: 2 cited for cache show it abnormal; 1 cited for cart shows it abnormal.');
  assert.deepEqual(evidence.texts('Code'), ['c1', 'c2', 'c3']);
  assert.match(evidence.text(), /^Read the latency of cache\nNormal 2\.03, now 402: abnormal since 10 s before the alarm\n✓ cache$/m);
  assert.match(evidence.text(), /^Checked what cart calls, and what calls it\ncart: its latency is abnormal\n✓ cart$/m);
  assert.match(evidence.text(), /^✓ cache cites c1, c2: c1, c2 show cache abnormal$/m);

  assert.deepEqual(drafts.messages().map((m) => [m.title, m.text]), [
    ['Drafts only', 'Sherlog sends nothing. A person reviews these, then sends or edits them.'],
    ['Check before sending', 'mentions cache, also an internal service name'],
  ]);
  assert.deepEqual(drafts.headings(), ['Ticket note', 'Customer update']);
  assert.deepEqual(drafts.lozenges(), ['Draft', 'Draft for a person to send']);
  assert.ok(drafts.texts('Text').includes(DONE.verdict.customer_update));
});

const SCROLLS = { overflowX: 'auto', position: 'relative' };

test("the verdict's tables keep a width their words fit, and scroll in a box of their own in a narrower panel", async () => {
  answer({ ...PANEL_OPENS, get: DONE, spaces: { spaces: [] } });
  const panel = await openPage('panel');
  assert.deepEqual(panel.wideTables(), [
    { label: 'Why each other suspect is not the cause', scroll: SCROLLS, minWidth: '580px', widths: [18, 40, 42] },
    { label: 'The read-only calls Sherlog made, and which suspect cited each', scroll: SCROLLS, minWidth: '600px', widths: [8, 27, 35, 30] },
  ]);
  assert.equal(panel.all('DynamicTable').length, 2, 'no table squeezed to the panel');
});

test('a hand-over names no root cause: its line says so, then why and whom to look at first, and it rules nothing out', async () => {
  const { panel, line } = await verdictOf(HANDED);
  assert.deepEqual(line, ['Handed to a person', 'cache: unsure']);
  assert.equal(panel.text().split('\n')[line.length], 'The model was under 80% sure, so Sherlog names no cause. Look at cache first.');
  assert.ok(!panel.headings().some((h) => h.startsWith('Root cause')));
  await panel.click(HOW_SURE);
  assert.match(panel.text(), /^Unsure: when Sherlog was this sure, it was right 24 times in 38 \(on 252 benchmark outages\)\.$/m);
  assert.deepEqual(panel.texts('Tab'), ['Why', 'Ruled out', 'Evidence', 'Drafts']);
  const ruledOut = panel.within(panel.all('TabPanel')[1]);
  assert.match(ruledOut.text(), /^Sherlog handed this to a person, so it ruled nothing out\.$/m);
  assert.deepEqual(ruledOut.all('Row'), []);
  assert.match(panel.within(panel.all('TabPanel')[0]).text(), /^Why cache was the first suspect: /);
  assert.ok(!panel.text().includes('checked by plain code'), 'no root cause, so no evidence line for one');
});

test("a verdict whose last minute read showed no latency or error rate abnormal says, under its lozenge, that it is outside its measured record", async () => {
  const { panel, line } = await verdictOf({ ...FROM_MONITORING, quietLastMinute: true });
  // the answer stays; how sure says it was not measured, as "very likely" would claim the record the run is outside of
  assert.deepEqual(line, ['Root cause: payment', 'Not measured here', 'Request a rollback']);
  assert.equal(panel.text().split('\n')[line.length], OUTSIDE_RECORD);
  assert.deepEqual(panel.messages().filter((m) => m.appearance === 'warning'), [{ title: undefined, appearance: 'warning', text: OUTSIDE_RECORD }]);
  await panel.click(HOW_SURE);
  assert.ok(!panel.text().includes('when Sherlog was this sure'));
  assert.equal(panel.text().split('\n').filter((l) => l === OUTSIDE_RECORD).length, 2); // and in place of the record
  const { panel: handed } = await verdictOf({ ...HANDED, quietLastMinute: true });
  assert.ok(handed.text().includes(OUTSIDE_RECORD));
  const { panel: measured } = await verdictOf(FROM_MONITORING);
  assert.ok(!measured.text().includes(OUTSIDE_RECORD));
});

test("Claude Opus out of reach: a hand-over of Claude Haiku's suspect, saying why, and the re-check shown as not made", async () => {
  const unreached = { ...FROM_MONITORING, verdict: { ...FROM_MONITORING.verdict, answer: null, why_not: {}, blast: undefined,
    escalation: 'the stronger model could not be reached, so a person decides', model: 'claude-haiku-5-5', unreached: 'claude-opus-5-5' } };
  const { panel, line } = await verdictOf(unreached);
  assert.deepEqual(line, ['Handed to a person', 'payment: very likely']);
  assert.equal(panel.text().split('\n')[line.length], 'The stronger model could not be reached, so a person decides. Look at payment first.');
  assert.ok(panel.lozenges().includes('✗ Not re-checked: Claude Opus could not be reached'));
  assert.ok(!panel.lozenges().includes('✓ Re-checked by Claude Opus'));
  assert.match(panel.within(panel.all('TabPanel')[0]).text(), /^How it was checked: Claude Haiku's first answer did not stand \(payment would explain more of the outage than checkout\), and Claude Opus could not be reached to investigate afresh, so a person decides\.$/m);
});

test('nothing stood out: its line says so with one button, to have Claude investigate anyway; why, the first look, and no tabs', async () => {
  const queued = { phase: 'queued', kind: 'monitoring', requestId: '2-b', by: 'person', startedAt: Date.now(), updatedAt: Date.now() };
  const { panel, line } = await verdictOf(QUIET);
  assert.deepEqual(line, ['Nothing stands out', 'Investigate with Claude anyway']);
  assert.deepEqual(panel.primaries(), ['Investigate with Claude anyway']);
  const words = panel.text().split('\n');
  assert.equal(words[line.length], 'The strongest reading, the CPU of cart, is 6.2 standard deviations above its healthy level, under 10. '
    + 'Sherlog names no root cause and did not ask Claude.');
  assert.match(words[line.length + 1], /^If this is an outage, Claude investigates the same 10 minutes .* investigate again with the time it started instead\.$/);
  assert.deepEqual(panel.messages().map((m) => m.title), ['First look, by plain rules (no AI)']);
  assert.equal(panel.messages()[0].text, '1. cart: CPU about 39.3%, normally 30%'
    + 'Ranked by how many of the abnormal services each one could explain through the call graph.'); // no verdict will replace it
  assert.deepEqual(panel.texts('Tab'), []);
  assert.ok(!panel.headings().some((h) => h.startsWith('Root cause')));
  assert.ok(panel.buttons().includes('Skip to the post-incident review'));
  assert.ok(panel.buttons().includes('Yes, nothing was broken'));
  assert.ok(!panel.buttons().includes('Resolve without the fix check')); // like a hand-over, the resolve gate holds nothing
  await panel.click(HOW_SURE);
  assert.ok(panel.texts('Text').includes(QUIET_RECORD));
  assert.ok(!panel.text().includes(LATE_RECORD));
  answer({ ...PANEL_OPENS, get: queued, start: queued });
  await panel.click('Investigate with Claude anyway');
  assert.deepEqual(calls.find((c) => c.key === 'start').payload, { kind: 'monitoring', end: QUIET.end, anyway: true });
  assert.match(panel.text(), /^Queued\. Sherlog starts in a few seconds…$/m);
});

test('investigating anyway can be refused, and the panel says why and stays', async () => {
  const { panel } = await verdictOf(QUIET);
  answer({ ...PANEL_OPENS, get: QUIET, start: { ...QUIET, refused: 'Sherlog is already working on this issue.' } });
  await panel.click('Investigate with Claude anyway');
  assert.match(panel.text(), /^Sherlog is already working on this issue\.$/m);
  answer({ ...PANEL_OPENS, get: QUIET, start: () => { throw new Error('There was an error invoking the function'); } });
  await panel.click('Investigate with Claude anyway');
  assert.match(panel.text(), /^The investigation could not be started\. Try again in a minute\.$/m);
  assert.deepEqual(panel.primaries(), ['Investigate with Claude anyway']);
});

test('a verdict a person asked for anyway says how sure, and that it was measured where something stood out', async () => {
  const { panel } = await verdictOf({ ...FROM_MONITORING, anyway: true });
  await panel.click(HOW_SURE);
  assert.match(panel.text(), /^Nothing stood out in these readings, and a person asked Claude to investigate anyway\. /m);
});

test("an answer from monitoring with a deploy: the line names the cause, when it was deployed, how sure and the rollback request, the only primary button; the explanation follows", async () => {
  const { panel, line } = await verdictOf(DEPLOYED);
  assert.deepEqual(line, ['Root cause: payment, deployed 6 minutes before the outage began', 'Very likely', 'Request a rollback']);
  assert.deepEqual(panel.primaries(), ['Request a rollback']);
  const words = panel.text().split('\n');
  assert.equal(words[line.length], PAYMENT_EVIDENCE);
  assert.equal(words[line.length + 1], 'This files a request to roll back payment through your change process, with the evidence. Sherlog changes nothing itself: a person approves.');
  assert.match(panel.within(panel.all('TabPanel')[0]).text(), /^The outage: checkout and frontend were abnormal as well as payment\.\nWhy payment: /);
  // the deploy stays in sight under the checks, with nothing to open
  assert.match(panel.above(HOW_SURE).at(-1), /^payment was deployed at \d\d:\d\d UTC, 6 minutes before the outage began \(ReplicaSet payment-7c9d8f6b5d, namespace shop\): roll back that deploy\.$/);
});

/** 'graphDeploy' as src/teamwork-graph.js answers it: payment's production deploy 7 minutes before the outage began
    (DEPLOYED's start), with its merged pull request, both links from GitHub. */
const GRAPH = { service: 'payment', began: DEPLOYED.deploy.began, at: DEPLOYED.deploy.began - 7 * 60, name: 'Deploy to production #212',
  url: 'https://github.com/acme/payment/actions/runs/9001', items: ['DEV-41'], more: 0,
  pr: { number: '128', title: 'Raise the pool size', url: 'https://github.com/acme/payment/pull/128', repo: 'acme/payment', author: 'Ana Lee' } };
const GRAPH_LINE = 'Deployed with PR #128 "Raise the pool size" (acme/payment, Ana Lee, deployed 7 minutes before the outage began), in Deploy to production #212 for DEV-41.';
const asksGraph = () => calls.filter((c) => c.key === 'graphDeploy').length;

test('a root cause from your monitoring: the deploy and pull request Teamwork Graph shows you, linked, under the checks and above the store\'s deploy line', async () => {
  const { panel, line } = await verdictOf(DEPLOYED, { graphDeploy: GRAPH });
  assert.deepEqual(line, ['Root cause: payment, deployed 6 minutes before the outage began', 'Very likely', 'Request a rollback']); // unchanged
  const above = panel.above(HOW_SURE);
  assert.deepEqual(above.slice(-4, -2), ['✓ Explains all 3 abnormal services', '✓ Re-checked by Claude Opus']);
  assert.equal(above.at(-2), GRAPH_LINE);
  assert.match(above.at(-1), /^payment was deployed at \d\d:\d\d UTC, 6 minutes before the outage began \(ReplicaSet payment-7c9d8f6b5d, namespace shop\): roll back that deploy\.$/);
  assert.deepEqual(panel.all('Link').filter((l) => l.props.openNewTab).map((l) => [panel.within(l).text(), l.props.href]),
    [['PR #128', GRAPH.pr.url], ['Deploy to production #212', GRAPH.url]]);
  assert.ok(asksGraph() >= 1);
  // with no pull request of its repository, and a deploy with no link: the deploy alone, in plain words
  const { panel: alone } = await verdictOf(FROM_MONITORING, { graphDeploy: { ...GRAPH, url: null, pr: null } });
  assert.equal(alone.above(HOW_SURE).at(-1), 'payment was deployed to production 7 minutes before the outage began, in Deploy to production #212 for DEV-41.');
  assert.deepEqual(alone.all('Link').filter((l) => l.props.openNewTab), []);
});

test('where Teamwork Graph shows no deploy (a site without that data, or the scopes not approved), the panel reads as it did before', async () => {
  for (const nothing of [null, {}]) {
    const { panel } = await verdictOf(DEPLOYED, { graphDeploy: nothing });
    assert.ok(asksGraph() >= 1, 'it was asked');
    assert.match(panel.above(HOW_SURE).at(-1), /^payment was deployed at \d\d:\d\d UTC, 6 minutes before the outage began/);
    assert.ok(!panel.text().includes('Deployed with'));
  }
  const failing = await verdictOf(FROM_MONITORING, { graphDeploy: () => { throw new Error('resolver failed'); } });
  assert.deepEqual(failing.panel.above(HOW_SURE).slice(-3), ['✓ Evidence checked by code', '✓ Explains all 3 abnormal services', '✓ Re-checked by Claude Opus']);
});

test('a demo, a sample, an attached file, a hand-over or nothing standing out never asks Teamwork Graph', async () => {
  for (const run of [{ ...DEPLOYED, demo: true }, DONE, HANDED, { ...FROM_MONITORING, kind: 'upload' }, QUIET,
    { ...FROM_MONITORING, verdict: { ...FROM_MONITORING.verdict, answer: null, escalation: 'confidence 70% is below 80%' } }]) {
    const { panel } = await verdictOf(run, { graphDeploy: GRAPH });
    assert.equal(asksGraph(), 0, `${run.kind} ${run.demo ? 'demo' : ''}`);
    assert.ok(!panel.text().includes('Deployed with'));
  }
});

test('above the fold: the line with how sure and its one button, what the step does, and the checks; how sure and from what open under one quiet button, and close again', async () => {
  const { panel } = await verdictOf(FROM_MONITORING);
  assert.deepEqual(panel.above(HOW_SURE), [
    'Root cause: payment', 'Very likely', 'Request a rollback', PAYMENT_EVIDENCE,
    'This files a request to roll back payment through your change process, with the evidence. Sherlog changes nothing itself: a person approves.',
    '✓ Evidence checked by code', '✓ Explains all 3 abnormal services', '✓ Re-checked by Claude Opus',
  ]);
  const calibration = 'Very likely: when Sherlog was this sure, it was right 267 times in 268 (benchmark outages, read from metrics alone).';
  const provenance = 'Sherlog investigation from your monitoring. Investigated by itself when the incident was created, from your monitoring.';
  const closed = () => !panel.text().includes(calibration) && !panel.text().includes(provenance);
  const [disclosure] = panel.rowOf(HOW_SURE);
  assert.deepEqual(disclosure, [HOW_SURE, 'subtle']);
  // the state is in the button's name, with no icon whose glyph name a screen reader would read out with it
  const toggle = () => panel.all('Button').find((b) => /how sure, and from what$/.test(panel.within(b).text()));
  assert.ok(closed(), 'closed at first');
  assert.equal(toggle().props.iconAfter, undefined);

  await panel.click(HOW_SURE);
  const words = panel.text().split('\n');
  assert.deepEqual(words.slice(words.indexOf(HIDE_HOW_SURE), words.indexOf(HIDE_HOW_SURE) + 3), [HIDE_HOW_SURE, calibration, provenance]);
  assert.ok(!panel.buttons().includes(HOW_SURE));

  await panel.click(HIDE_HOW_SURE);
  assert.ok(closed(), 'closed again');
  // after it, the quiet actions side by side in one row, never lines of their own between sections
  assert.deepEqual(panel.rowOf('Skip to the post-incident review'),
    [['Skip to the post-incident review', 'subtle'], ['Resolve without the fix check', 'subtle']]);
  assert.ok(words.indexOf('Skip to the post-incident review') > words.indexOf(provenance));
});

test('an answer with no deploy found names none in its line; the rollback request is still the next step', async () => {
  assert.deepEqual((await verdictOf(FROM_MONITORING)).line, ['Root cause: payment', 'Very likely', 'Request a rollback']);
  const { service, began } = DEPLOYED.deploy;
  const { panel, line } = await verdictOf({ ...DEPLOYED, deploy: { service, began, at: null } }); // the store saw none
  assert.deepEqual(line, ['Root cause: payment', 'Very likely', 'Request a rollback']);
  assert.match(panel.text(), /^No new version of payment was deployed in the 30 minutes before the outage began: /m); // said below
});

const VERIFIED = { at: Date.now(), cleared: true, service: 'payment', method: 'monitoring', stillAbnormal: [] };

test("once the rollback is requested, the line's one button is Verify the fix", async () => {
  const { panel, line } = await verdictOf({ ...DEPLOYED, rollbackKey: 'OPS-42' });
  assert.deepEqual(line, ['Root cause: payment, deployed 6 minutes before the outage began', 'Very likely', 'Verify the fix']);
  assert.deepEqual(panel.primaries(), ['Verify the fix']);
  assert.match(panel.text(), /^Rollback requested: OPS-42, linked to this incident\.$/m);
});

test("once the fix is verified, the one next step is Write the review, under the space it is written to", async () => {
  const { panel, line } = await verdictOf({ ...DEPLOYED, rollbackKey: 'OPS-42', fixCheck: VERIFIED });
  assert.deepEqual(line, ['Root cause: payment, deployed 6 minutes before the outage began', 'Very likely']);
  assert.deepEqual(panel.primaries(), ['Write the review']);
  const words = panel.text().split('\n');
  assert.equal(words.indexOf('Write the review'), words.indexOf('Confluence space') + 1, 'the button comes right under the picker');
  assert.deepEqual(panel.messages()[0], { title: 'The fix is verified', appearance: 'success',
    text: 'After the team rolled back payment, every reading is back to normal: the fix worked.' });
});

test("once the outage's symptoms stopped, the panel says what is still abnormal elsewhere, verifies nothing, and offers Check again", async () => {
  const partly = { ...VERIFIED, cleared: false, partly: true, stillAbnormal: ['cache memory'] };
  const { panel, line } = await verdictOf({ ...DEPLOYED, rollbackKey: 'OPS-42', fixCheck: partly });
  assert.deepEqual(line, ['Root cause: payment, deployed 6 minutes before the outage began', 'Very likely', 'Check again']);
  assert.deepEqual(panel.messages()[0], { title: "The outage's symptoms stopped", appearance: 'information',
    text: "After the team rolled back payment, the outage's symptoms stopped and payment is back to normal: no latency or error rate is abnormal. Still abnormal elsewhere: cache memory. Check those before resolving." });
  // among the verdict's checks: a fact, with no tick or cross, never the green of a verified fix
  const check = panel.all('Lozenge').find((l) => textOf(l).includes('Symptoms stopped'));
  assert.deepEqual([textOf(check), check.props.appearance], ['Symptoms stopped, fix not verified', 'default']);
  assert.ok(panel.buttons().includes('Resolve without the fix check'), 'the resolve gate still waits, so the sign-off stays');
});

test('while Sherlog works: where it is, what it is doing, and the no-AI first look, with no controls to start again', async () => {
  answer({ ...PANEL_OPENS, get: RUNNING });
  const panel = await openPage('panel');
  const [tracker] = panel.all('ProgressTracker');
  assert.deepEqual(tracker.props.items.map((s) => [s.label, s.status]), [['Start', 'visited'], ['Investigate', 'current'], ['Verdict', 'unvisited']]);
  assert.match(panel.text(), /^Claude is investigating with read-only tools; plain code checks every call it cites…$/m);
  assert.match(panel.text(), /^2 read-only calls so far$/m);
  const [firstLook] = panel.messages();
  assert.equal(firstLook.title, 'First look, by plain rules: no AI yet');
  assert.match(firstLook.text, /1\. cache: latency about 402 ms, normally 2\.03 ms/);
  assert.match(firstLook.text, /3\. checkout: latency about 553 ms, normally 143 ms/);
  assert.deepEqual(panel.buttons(), []);
});

test("while Atlassian's Claude is busy, the panel says when Sherlog tries again", async () => {
  // as the queue consumer saves a run it puts back on the queue (retryLater in src/index.js)
  answer({ ...PANEL_OPENS, get: { phase: 'queued', kind: 'sample', startedAt: Date.now() - 90_000, retry: { attempt: 2, of: 4, wait: 75 },
    requestId: RUNNING.requestId, by: 'person', updatedAt: Date.now() - 1_000 } });
  const panel = await openPage('panel');
  assert.match(panel.text(), /^Atlassian's Claude is busy, so Sherlog tries again in about 2 min \(attempt 2 of 4\)\.$/m);
  assert.deepEqual(panel.all('ProgressTracker')[0].props.items.map((s) => s.status), ['current', 'unvisited', 'unvisited']);
});

test('a run in progress is read again every 3 seconds, and its verdict replaces the progress when it is done', async () => {
  let stored = RUNNING;
  answer({ ...PANEL_OPENS, get: () => stored, spaces: { spaces: [] } });
  const panel = await openPage('panel');
  assert.equal(panel.all('ProgressTracker').length, 1);
  stored = DONE;
  mock.timers.tick(POLL_MS - 1);
  await settle();
  assert.equal(panel.all('ProgressTracker').length, 1, 'not read again before 3 seconds');
  mock.timers.tick(1);
  await settle();
  assert.equal(panel.all('ProgressTracker').length, 0);
  assert.equal(panel.headings()[0], 'Root cause: cache');
});

test('a verdict saved before its last save is read on until the run is commented, then the panel stops reading it', async () => {
  const { commented, ...early } = DONE; // as runLocal saves it, before the deploy, the truth and the comment
  assert.equal(commented, true);
  let stored = early;
  answer({ ...PANEL_OPENS, get: () => stored, spaces: { spaces: [] } });
  await openPage('panel');
  const reads = () => calls.filter((c) => c.key === 'get').length;
  const first = reads();
  mock.timers.tick(POLL_MS);
  await settle();
  assert.equal(reads(), first + 1, 'read again while the run is not yet commented');
  stored = DONE;
  mock.timers.tick(POLL_MS);
  await settle();
  const last = reads();
  mock.timers.tick(POLL_MS * 2);
  await settle();
  assert.equal(reads(), last, 'no more reads once the run is commented');
});

test('a run with no progress for 8 minutes has stopped: the panel says so, stops reading it, and offers to start again', async () => {
  answer({ ...PANEL_OPENS, get: { ...RUNNING, updatedAt: Date.now() - 9 * 60_000 } });
  const panel = await openPage('panel');
  assert.deepEqual(panel.messages().map((m) => [m.appearance, m.text]),
    [['warning', 'The last run stopped without finishing. Start it again below.']]);
  assert.equal(panel.all('ProgressTracker').length, 0);
  assert.ok(panel.headings().includes('Investigate this incident'));
  const reads = calls.filter((c) => c.key === 'get').length;
  mock.timers.tick(POLL_MS);
  await settle();
  assert.equal(calls.filter((c) => c.key === 'get').length, reads);
});

test('a run that failed says so with its reason, and the controls to start again are open', async () => {
  answer({ ...PANEL_OPENS, get: FAILED });
  const panel = await openPage('panel');
  assert.deepEqual(panel.messages(), [{ title: 'The run did not finish', appearance: 'error', text: FAILED.error }]);
  assert.ok(panel.headings().includes('Investigate this incident'));
  assert.ok(panel.buttons().includes(TRY_DEMO));
});

test('when the verdict cannot be read, the panel says why and still offers to investigate', async () => {
  answer({ ...PANEL_OPENS, get: () => { throw new Error('There was an error invoking the function - Function timed out'); } });
  const panel = await openPage('panel');
  assert.deepEqual(panel.messages(), [{ title: undefined, appearance: 'warning', text: 'There was an error invoking the function - Function timed out' }]);
  assert.ok(panel.headings().includes('Investigate this incident'));
});

test('the panel shows a spinner until the verdict is read', async () => {
  answer({ ...PANEL_OPENS, get: () => new Promise(() => {}) });
  const panel = await openPage('panel');
  assert.equal(panel.text(), "Reading Sherlog's verdict on this issue");
  assert.equal(panel.all('Spinner').length, 1);
});

test('with monitoring connected, a person picks when it started and investigates; the panel then follows the run', async () => {
  const queued = { phase: 'queued', kind: 'monitoring', requestId: '1-a', by: 'person', startedAt: Date.now(), updatedAt: Date.now() };
  answer({ ...PANEL_OPENS, 'source:status': { connected: true, demo: false, auto: true }, start: queued });
  const panel = await openPage('panel');
  assert.match(panel.text(), /^Sherlog reads 10 minutes of your monitoring, from 5 minutes before the incident started, and investigates them\. New incidents are investigated this way as they are created\.$/m);
  assert.match(panel.text(), /attach a telemetry export of the outage/);
  await panel.choose('When did it start?', 30);
  await panel.click('Investigate from monitoring');
  const [started] = calls.filter((c) => c.key === 'start');
  assert.equal(started.payload.kind, 'monitoring');
  assert.ok(Math.abs(started.payload.end - windowEnd(30)) < 5, 'reads the 10 minutes from 5 before the time picked');
  assert.match(panel.text(), /^Queued\. Sherlog starts in a few seconds…$/m);
  assert.ok(!panel.headings().includes('Investigate this incident'));
});

test('a start Sherlog refuses is said, and the panel stays as it was', async () => {
  answer({ ...PANEL_OPENS, meta: { labOn: true, services: [], faults: [] },
    start: { refused: 'This site has used its 30 investigations for today. Try again tomorrow.' } });
  const panel = await openPage('panel');
  await panel.click(TRY_DEMO);
  await panel.click('Investigate a sample outage');
  assert.deepEqual(calls.find((c) => c.key === 'start').payload, { kind: 'sample' });
  assert.deepEqual(panel.messages().map((m) => [m.appearance, m.text]),
    [['warning', 'This site has used its 30 investigations for today. Try again tomorrow.']]);
  assert.equal(panel.all('ProgressTracker').length, 0);
});

test('with a telemetry file attached, the panel offers to investigate it by name', async () => {
  answer({ ...PANEL_OPENS, attachments: [{ id: '10041', filename: 'checkout-outage.json', size: 51234 }], start: { refused: 'stop here' } });
  const panel = await openPage('panel');
  assert.doesNotMatch(panel.text(), /attach a telemetry export/);
  await panel.click('Investigate checkout-outage.json');
  assert.deepEqual(calls.find((c) => c.key === 'start').payload, { kind: 'upload', attachmentId: '10041' });
});

test('a person says Sherlog was wrong and names the real cause; the panel then shows what the team said', async () => {
  answer({ ...PANEL_OPENS, get: DONE, spaces: { spaces: [] },
    feedback: (payload) => ({ ...DONE, feedback: { ...cleanFeedback(payload, DONE), at: Date.now() } }) });
  const panel = await openPage('panel');
  assert.ok(panel.headings().includes('Was Sherlog right?'));
  await panel.click('No');
  assert.deepEqual(panel.options('What was the real cause?'), ['cache', 'cart', 'checkout', 'frontend', 'Something else']);
  await panel.choose('What was the real cause?', 'cart');
  await panel.click('Save');
  assert.deepEqual(calls.find((c) => c.key === 'feedback').payload, { right: false, cause: 'cart', shown: DONE.requestId });
  assert.match(panel.text(), /^The team marked this verdict wrong: the real cause was cart\.$/m);
  assert.ok(!panel.headings().includes('Was Sherlog right?'));
});

test('a practice incident whose run failed, or never started, is investigated again from the demo store in one click', async () => {
  const failed = { ...FAILED, kind: 'monitoring', error: "Atlassian's Claude rate limit was reached; try again in a minute." };
  for (const get of [failed, null]) {
    answer({ ...PANEL_OPENS, get, realIncident: { real: false, practice: true }, start: { refused: 'stop here' } });
    const panel = await openPage('panel');
    assert.deepEqual(panel.primaries(), ['Investigate the demo outage again']);
    assert.ok(!panel.text().includes('Connect your monitoring'), 'a practice incident needs no store connected');
    await panel.click('Investigate the demo outage again');
    assert.deepEqual(calls.find((c) => c.key === 'start').payload, { kind: 'monitoring', demoStore: true });
  }
  answer({ ...PANEL_OPENS, get: failed }); // any other work item is offered its own investigation, never the demo store's
  assert.ok(!(await openPage('panel')).buttons().includes('Investigate the demo outage again'));
});

test('a read that failed once is said only until the next one works; a second click on a start sends one', async () => {
  let reads = 0;
  answer({ ...PANEL_OPENS, get: () => { reads += 1; if (reads === 2) throw new Error('Function timed out'); return reads < 4 ? RUNNING : DONE; }, spaces: { spaces: [] } });
  const panel = await openPage('panel');
  mock.timers.tick(POLL_MS);
  await settle();
  assert.match(panel.text(), /^Function timed out$/m);
  mock.timers.tick(POLL_MS);
  await settle();
  assert.doesNotMatch(panel.text(), /Function timed out/, 'the next read worked: nothing is wrong any more');
  // two clicks before the first start answers: one start
  let started;
  answer({ ...PANEL_OPENS, 'source:status': { connected: true, demo: true, auto: true }, start: () => new Promise((resolve) => { started = resolve; }) });
  const fresh = await openPage('panel');
  const press = fresh.all('Button').find((b) => textOf(b) === 'Investigate from monitoring').props.onClick;
  press();
  press();
  await settle();
  assert.equal(calls.filter((c) => c.key === 'start').length, 1);
  started({ refused: 'stop here' });
  await settle();
});

test('on a real incident no demo is offered, only the way to a practice incident', async () => {
  answer({ ...PANEL_OPENS, realIncident: { real: true } });
  const panel = await openPage('panel');
  assert.ok(!panel.buttons().includes(TRY_DEMO));
  assert.ok(panel.buttons().includes('Create a demo incident'));
  assert.match(panel.text(), /^New to Sherlog\? Demos never run on a real incident\./m);
});

test('the demos ask the lab what it can break only when opened, and a drill needs a service and a fault', async () => {
  answer({ ...PANEL_OPENS, meta: { labOn: true, services: ['cart', 'payment'], faults: ['latency', 'errors'] }, start: { refused: 'stop here' } });
  const panel = await openPage('panel');
  assert.ok(!calls.some((c) => c.key === 'meta'), 'opening the panel calls no one');
  await panel.click(TRY_DEMO);
  assert.ok(calls.some((c) => c.key === 'meta'));
  assert.ok(panel.headings().includes('Try Sherlog on a demo'));
  assert.ok(panel.isDisabled('Break it for real'));
  assert.ok(!panel.isDisabled('Summon Moriarty'));
  assert.ok(panel.wraps('Summon Moriarty'), 'the two drills go one under the other when they do not fit side by side');
  // what Moriarty is, said where it is offered
  const words = panel.text().split('\n');
  assert.equal(words[words.indexOf('Summon Moriarty') + 1],
    "Moriarty: a second AI agent that breaks Sherlog's lab on purpose, to test whether Sherlog finds the cause.");
  await panel.choose('Service to break', 'payment');
  await panel.choose('Fault', 'latency');
  assert.ok(!panel.isDisabled('Break it for real'));
  await panel.click('Break it for real');
  assert.deepEqual(calls.find((c) => c.key === 'start').payload, { kind: 'drill', service: 'payment', fault: 'latency' });
});

test('with the lab switched off, its drills are disabled and the panel says why', async () => {
  answer({ ...PANEL_OPENS, meta: { labOn: false, services: [], faults: [] } });
  const panel = await openPage('panel');
  await panel.click(TRY_DEMO);
  assert.match(panel.text(), /^The real-system lab is switched off on the Sherlog server right now\.$/m);
  assert.ok(panel.isDisabled('Break it for real'));
  assert.ok(panel.isDisabled('Summon Moriarty'));
  assert.ok(!panel.isDisabled('Investigate a sample outage'));
});

test("earlier runs wait behind the verdict's one button, and list what each found", async () => {
  const earlier = { ...slim('run:INC-7', { ...DONE, feedback: { right: true, cause: null } }), updatedAt: Date.UTC(2026, 11, 4, 9, 30) };
  answer({ ...PANEL_OPENS, get: DONE, history: [earlier], spaces: { spaces: [] } });
  const panel = await openPage('panel');
  await panel.click('Investigate again, earlier runs (1)');
  assert.ok(panel.headings().includes('Earlier runs on this issue'));
  const line = `Sample outage: cache · very likely · Confirmed · ${new Date(earlier.updatedAt).toLocaleString()}`;
  assert.ok(panel.texts('Text').includes(line), line);
});

test('seen before sits under the verdict and the checks it passed, above its tabs', async () => {
  const earlier = { issueKey: 'OPS-7', summary: 'Orders failing', at: Date.UTC(2026, 11, 1, 9, 30), service: 'payment', answered: true,
    metric: 'error_rate', sameReading: true, fixHeld: true, review: null };
  answer({ ...PANEL_OPENS, get: FROM_MONITORING, spaces: { spaces: [] },
    seenBefore: { service: 'payment', metric: 'error_rate', sameReading: true, more: 0, matches: [earlier] } });
  const words = (await openPage('panel')).text().split('\n');
  const seen = words.indexOf("Seen before: payment's error rate, 1 earlier incident");
  assert.ok(seen > words.indexOf('✓ Evidence checked by code'), words.join('\n'));
  assert.ok(seen < words.indexOf('Why'), words.join('\n'));
});

test('a run from monitoring with a Loki says beside its call graph what it read of the logs, or that it read none and why', async () => {
  const read = await verdictOf({ ...FROM_MONITORING, logs: { read: true, lines: 42, services: 3 } });
  assert.match(read.panel.text(), /^Logs: 42 warning and error lines from 3 services, read from Loki up to just after the alarm, for Claude beside the metrics\.$/m);
  const failed = await verdictOf({ ...FROM_MONITORING, logs: { read: false, why: 'Loki answered 401: check its token in Sherlog settings.' } });
  assert.match(failed.panel.text(), /^Logs: not read, so this verdict rests on the metrics alone\. Loki answered 401: check its token in Sherlog settings\.$/m);
  assert.doesNotMatch((await verdictOf(FROM_MONITORING)).panel.text(), /^Logs:/m);
});
