// "Add the resolve gate for me" on the settings page (src/frontend/gate-setup.jsx) and the glance's one line when the
// gate is on, rendered as Forge renders them, each resolver answered as src/gate-setup.js answers it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FROM_MONITORING, answer, calls, openPage, settle, textOf } from './ui-render.js';
import { DEMO_URL } from '../src/settings.js';

const SETTINGS = { url: DEMO_URL, config: null, auto: true, demo: true, nothingStandsOut: false, hasToken: false, gateSeen: null, gate: null };
const INC = { label: 'Incidents (INC), company-managed', value: 'INC' };
const OPS = { label: 'Ops (OPS), team-managed', value: 'OPS' };
const GATE = { projectKey: 'INC', projectId: '10000', issueTypes: ['10001'], ari: 'ari:cloud:ecosystem::extension/a/e/static/sherlog-fix-gate', at: 1,
  workflows: [{ id: 'wf-inc', name: 'Incident workflow', transitions: [{ id: '21', name: 'Resolve' }, { id: '31', name: 'Close' }] }] };
const [ADD, REMOVE, PROJECT] = ['Add the resolve gate for me', 'Remove the gate', 'Incident project'];
const chosen = (page) => page.all('Select').find((s) => s.props.inputId?.endsWith('sherlog-gate-project')).props.value;
const BY_HAND = 'By hand instead, in Jira: edit the workflow your incidents use, select each transition that resolves them, '
  + 'add a validator, pick Sherlog fix check, and publish the workflow.';

test('with one incident project, it is found for the admin, and one click adds the gate and says exactly what changed', async () => {
  answer({ 'settings:get': SETTINGS, 'gate:projects': { projects: [INC] },
    'gate:add': { done: 'added', project: 'INC', changed: [{ workflow: 'Incident workflow', transitions: ['Resolve', 'Close'] }], kept: [], gate: GATE } });
  const page = await openPage('settings');
  assert.match(page.text(), /^Resolve gate: off\.$/m);
  assert.deepEqual(chosen(page), INC);
  assert.ok(!page.buttons().includes(REMOVE));
  assert.match(page.text(), new RegExp(`^${BY_HAND.replace(/[.,]/g, '\\$&')}$`, 'm'), 'the manual steps stay, as the fallback');
  assert.match(page.text(), /It works on company-managed projects whose workflow no other project uses, and on team-managed projects, whose workflow is their own; it refuses a shared or read-only workflow and says why\./);
  await page.click(ADD);
  assert.deepEqual(calls.filter((c) => c.key === 'gate:add').map((c) => c.payload), [{ project: 'INC' }]);
  assert.ok(page.wraps(REMOVE), 'Remove the gate goes under Add when the two do not fit side by side');
  assert.deepEqual(page.messages().at(-1), { title: 'Resolve gate added for INC', appearance: 'success',
    text: 'Added Sherlog fix check to "Incident workflow": Resolve, Close. Nothing else in the workflow changed.' });
  assert.match(page.text(), /^Resolve gate: on for INC, fails open\. Sherlog added its fix check to "Incident workflow" \(Resolve, Close\)\.$/m);
  assert.ok(page.buttons().includes(REMOVE));
});

test('with several incident projects the admin picks one, and until then the button cannot be clicked', async () => {
  answer({ 'settings:get': SETTINGS, 'gate:projects': { projects: [INC, OPS] },
    'gate:add': { done: 'added', project: 'OPS', changed: [{ workflow: 'OPS workflow', transitions: ['Done'] }],
      kept: [{ workflow: 'OPS workflow', transitions: ['Won\'t do'] }], gate: { ...GATE, projectKey: 'OPS' }, taskId: '10050' } });
  const page = await openPage('settings');
  assert.deepEqual(page.options(PROJECT), [INC.label, OPS.label]);
  assert.equal(chosen(page), null);
  assert.equal(page.isDisabled(ADD), true);
  await page.choose(PROJECT, 'OPS');
  assert.equal(page.isDisabled(ADD), false);
  await page.click(ADD);
  assert.deepEqual(calls.find((c) => c.key === 'gate:add').payload, { project: 'OPS' });
  assert.equal(page.messages().at(-1).text, 'Added Sherlog fix check to "OPS workflow": Done. Already there: "OPS workflow": Won\'t do. '
    + 'Nothing else in the workflow changed. Jira is still applying it (task 10050).');
});

test('a second click says the gate is already there; a refusal is a warning in words, a failure an error, and the state stays', async () => {
  const answers = [
    { done: 'already', project: 'INC', changed: [], kept: [{ workflow: 'Incident workflow', transitions: ['Resolve', 'Close'] }], gate: GATE },
    { refused: '"Incident workflow" is also used by other projects, so adding the gate would change how their work items resolve.' },
    { error: 'Jira is busy with another workflow change (409), so nothing was changed. Try again in a minute.' },
  ];
  answer({ 'settings:get': { ...SETTINGS, gate: GATE, gateFailsClosed: true }, 'gate:projects': { projects: [INC, OPS] },
    'gate:add': () => answers.shift(), 'gate:remove': () => { throw new Error('the resolver is gone'); } });
  const page = await openPage('settings');
  const state = /^Resolve gate: on for INC, fails closed\. Sherlog added its fix check to "Incident workflow" \(Resolve, Close\)\.$/m;
  assert.match(page.text(), state);
  assert.deepEqual(chosen(page), INC, 'the project the gate is on');
  await page.click(ADD);
  assert.deepEqual(page.messages().at(-1), { title: 'The resolve gate is already on for INC', appearance: 'information',
    text: 'Sherlog fix check is already on "Incident workflow": Resolve, Close. Nothing was changed.' });
  await page.click(ADD);
  assert.deepEqual(page.messages().at(-1), { title: 'Sherlog did not change the workflow', appearance: 'warning',
    text: '"Incident workflow" is also used by other projects, so adding the gate would change how their work items resolve.' });
  await page.click(ADD);
  assert.deepEqual(page.messages().at(-1), { title: 'The gate was not changed', appearance: 'error',
    text: 'Jira is busy with another workflow change (409), so nothing was changed. Try again in a minute.' });
  assert.match(page.text(), state);
  await page.click(REMOVE);
  assert.deepEqual(page.messages().at(-1), { title: 'The gate was not changed', appearance: 'error', text: 'No answer from Sherlog. Try again.' });
  assert.match(page.text(), state);
});

test('the transitions left alone are named, with why, so the admin knows a false alarm can still be closed', async () => {
  const leftAlone = [{ workflow: 'Incident workflow', transitions: ['Cancel', "Won't do"] }];
  const answers = [
    { done: 'added', project: 'INC', changed: [{ workflow: 'Incident workflow', transitions: ['Resolve'] }], kept: [], leftAlone, gate: GATE },
    { done: 'already', project: 'INC', changed: [], kept: [{ workflow: 'Incident workflow', transitions: ['Resolve'] }], leftAlone, gate: GATE },
  ];
  answer({ 'settings:get': SETTINGS, 'gate:projects': { projects: [INC] }, 'gate:add': () => answers.shift() });
  const page = await openPage('settings');
  assert.match(page.text(), /Sherlog adds it to every transition that resolves an incident in the workflow your incident work type uses: into a Done status, but not one that cancels it, declines or rejects it, or closes it as won't do or a duplicate, so a false alarm can always be closed\. It changes nothing else there\./);
  const LEFT = ' Left alone, as they close without resolving (cancelled, declined, rejected, won\'t do or a duplicate): "Incident workflow": Cancel, Won\'t do.';
  await page.click(ADD);
  assert.equal(page.messages().at(-1).text, `Added Sherlog fix check to "Incident workflow": Resolve.${LEFT} Nothing else in the workflow changed.`);
  await page.click(ADD);
  assert.equal(page.messages().at(-1).text, `Sherlog fix check is already on "Incident workflow": Resolve.${LEFT} Nothing was changed.`);
});

test('Remove the gate undoes it, says what it took off, and the state reads off', async () => {
  answer({ 'settings:get': { ...SETTINGS, gate: GATE }, 'gate:projects': { projects: [INC] },
    'gate:remove': { done: 'removed', project: 'INC', changed: [{ workflow: 'Incident workflow', transitions: ['Resolve', 'Close'] }], gate: null } });
  const page = await openPage('settings');
  await page.click(REMOVE);
  assert.deepEqual(calls.filter((c) => c.key === 'gate:remove').length, 1);
  assert.deepEqual(page.messages().at(-1), { title: 'Resolve gate removed from INC', appearance: 'success',
    text: 'Removed Sherlog fix check from "Incident workflow": Resolve, Close. Nothing else in the workflow changed.' });
  assert.match(page.text(), /^Resolve gate: off\.$/m);
  assert.ok(!page.buttons().includes(REMOVE));
  answer({ 'settings:get': { ...SETTINGS, gate: GATE }, 'gate:projects': { projects: [INC] },
    'gate:remove': { done: 'gone', project: 'INC', changed: [], gate: null } });
  const again = await openPage('settings');
  await again.click(REMOVE);
  assert.deepEqual(again.messages().at(-1), { title: 'Nothing to remove in INC', appearance: 'information',
    text: "Sherlog's validator was already gone from the workflow, taken off by hand, so nothing was changed." });
});

test('the state line says what is saved: fails closed once the admin saves it', async () => {
  answer({ 'settings:get': { ...SETTINGS, gate: GATE }, 'gate:projects': { projects: [INC] }, 'settings:save': { saved: true, demo: true } });
  const page = await openPage('settings');
  await page.toggle('Resolve gate: fail closed');
  assert.match(page.text(), /^Resolve gate: on for INC, fails open\./m, 'not yet saved');
  await page.click('Save');
  assert.match(page.text(), /^Resolve gate: on for INC, fails closed\./m);
});

test('while Jira is asked, both buttons wait', async () => {
  let finish;
  answer({ 'settings:get': { ...SETTINGS, gate: GATE }, 'gate:projects': { projects: [INC] },
    'gate:add': () => new Promise((resolve) => { finish = resolve; }) });
  const page = await openPage('settings');
  const add = page.all('Button').find((b) => textOf(b) === ADD);
  const pending = add.props.onClick();
  await settle();
  assert.deepEqual([page.isDisabled(ADD), page.isDisabled(REMOVE)], [true, true]);
  finish({ done: 'already', project: 'INC', changed: [], kept: [{ workflow: 'Incident workflow', transitions: ['Resolve'] }], gate: GATE });
  await pending;
  await settle();
  assert.deepEqual([page.isDisabled(ADD), page.isDisabled(REMOVE)], [false, false]);
});

test('no incident project, or projects that cannot be read, are said, and the button cannot be clicked', async () => {
  answer({ 'settings:get': SETTINGS, 'gate:projects': { projects: [] } });
  let page = await openPage('settings');
  assert.match(page.text(), /^No project has a work type Sherlog takes for incidents \(one whose name says incident\), so there is no workflow to gate\.$/m);
  assert.equal(page.isDisabled(ADD), true);
  answer({ 'settings:get': SETTINGS, 'gate:projects': { error: 'Only a Jira admin can add the resolve gate.' } });
  page = await openPage('settings');
  assert.deepEqual(page.messages().at(-1), { title: 'Your projects could not be read', appearance: 'error', text: 'Only a Jira admin can add the resolve gate.' });
  assert.equal(page.isDisabled(ADD), true);
  answer({ 'settings:get': SETTINGS, 'gate:projects': () => { throw new Error('the resolver is gone'); } });
  page = await openPage('settings');
  assert.equal(page.isDisabled(ADD), true);
  assert.equal(page.all('Select').find((s) => s.props.inputId?.endsWith('sherlog-gate-project')).props.placeholder, 'Pick the project your incidents are filed in');
});

// --- the glance ------------------------------------------------------------------------------------------------

test('the glance says in one short line that a verdict is outside its measured record, and only then', async () => {
  answer({ get: { ...FROM_MONITORING, quietLastMinute: true }, 'gate:glance': { on: false } });
  assert.match((await openPage('glance')).text(), /^Outside Sherlog's measured record: check before acting\.$/m);
  answer({ get: FROM_MONITORING, 'gate:glance': { on: false } });
  assert.ok(!(await openPage('glance')).text().includes('measured record'));
  // the whole glance with both: four short lines, the details left to the panel
  answer({ get: { ...FROM_MONITORING, quietLastMinute: true }, 'gate:glance': { on: true, project: 'INC' } });
  assert.deepEqual((await openPage('glance')).text().split('\n'), ['Root cause: payment', 'Not measured here · evidence checked',
    "Outside Sherlog's measured record: check before acting.", 'Resolve gate on in INC: held open until the fix check clears or someone signs off.']);
});

test('the glance has one short line on the gate only when it is on, saying whether it holds this incident open', async () => {
  answer({ get: FROM_MONITORING, 'gate:glance': { on: true, project: 'INC' } });
  let glance = await openPage('glance');
  assert.match(glance.text(), /^Resolve gate on in INC: held open until the fix check clears or someone signs off\.$/m);
  answer({ get: { ...FROM_MONITORING, rollbackKey: 'OPS-42', fixCheck: { at: Date.now(), cleared: true, service: 'payment', method: 'monitoring', stillAbnormal: [] } },
    'gate:glance': { on: true, project: 'INC' } });
  glance = await openPage('glance');
  assert.match(glance.text(), /^Resolve gate on in INC: nothing holds it open\.$/m);
  // signed off, the gate no longer holds it: the glance says so, and who resolves it where the admin asks for another
  answer({ get: FROM_MONITORING, 'gate:glance': { on: true, project: 'INC' }, 'signoff:get': { signoff: { requestId: FROM_MONITORING.requestId }, separate: false } });
  assert.match((await openPage('glance')).text(), /^Resolve gate on in INC: signed off without the fix check, so nothing holds it open\.$/m);
  answer({ get: FROM_MONITORING, 'gate:glance': { on: true, project: 'INC' }, 'signoff:get': { signoff: { requestId: FROM_MONITORING.requestId }, separate: true } });
  assert.match((await openPage('glance')).text(), /^Resolve gate on in INC: signed off without the fix check; someone else resolves it\.$/m);
  for (const gate of [{ on: false }, () => { throw new Error('no answer'); }]) {
    answer({ get: FROM_MONITORING, 'gate:glance': gate });
    assert.doesNotMatch((await openPage('glance')).text(), /Resolve gate/);
  }
});
