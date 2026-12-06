// The dashboard gadget, "Sherlog: how incidents are going" (src/frontend/gadget.jsx), and its edit view
// (gadget-edit.jsx), rendered as Forge renders them: the context Forge gives a gadget (its configuration), and the
// resolver answered as src/index.js answers it, from the dashboard's own computations (gadgetOf).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DONE, FROM_MONITORING, HANDED, answer, calls, openPage, submitted } from './ui-render.js';
import { gadgetOf, slim } from '../src/dashboard.js';

const at = Date.UTC(2026, 11, 4, 14, 2);
const MINUTE = 60_000;
/** A run as the gadget's resolver reads it: slimmed, with its issue's creation time and whether Jira has it open. */
const row = (key, run, { created = null, open = true } = {}) => ({ ...slim(`run:${key}`, run), summary: key, created, open });
const SITE = [
  row('OPS-12', { ...FROM_MONITORING, rollbackKey: 'OPS-42', updatedAt: at, fixCheck: { at, cleared: true, service: 'payment' } },
    { created: at - 6 * MINUTE, open: false }),
  row('OPS-14', { ...FROM_MONITORING, updatedAt: at - 2 * MINUTE }, { created: at - 11 * MINUTE }),
  row('OPS-15', { ...FROM_MONITORING, feedback: { right: true }, updatedAt: at - 10 * MINUTE }, { created: at - 15 * MINUTE }),
  row('OPS-9', { ...DONE, feedback: { right: true }, updatedAt: at - 60 * MINUTE }, { created: at - 2 * 24 * 60 * MINUTE }),
  row('OPS-16', { ...HANDED, updatedAt: at - 70 * MINUTE }),
];
const gadget = (runs, project = 'OPS') => ({ project, ...gadgetOf(runs) });
const context = (project) => ({ extension: { type: 'jira:dashboardGadget', gadgetConfiguration: project === undefined ? {} : { project } } });

/** The gadget's figures: the bordered boxes it draws, each as its lines. */
const figuresOf = (page) => page.all('Box').filter((b) => b.props.xcss?.borderStyle === 'solid').map((b) => page.within(b).text());

test('the gadget shows the four figures in a few words each, then the open incidents waiting on a fix check, linked', async () => {
  answer({ 'view:getContext': context('OPS'), gadget: gadget(SITE) });
  const page = await openPage('gadget');
  assert.deepEqual(calls, [{ key: 'gadget', payload: { project: 'OPS' } }]);
  assert.deepEqual(figuresOf(page), [
    '3 of 3 right\nAccuracy here\nToo few to say yet: under 10 judged',
    '6 min\nIncident to verdict (median)\nOver 3 incidents',
    '1 of 5\nHanded to a person\nNamed the cause on its own in 4',
    "1 of 1\nFixes verified\nAfter the team's rollback",
  ]);
  const words = page.text().split('\n');
  assert.ok(words.includes('Waiting on a fix check: OPS-14, OPS-15.'), words.join('\n'));
  assert.deepEqual(page.all('Link').map((l) => l.props.href), ['/browse/OPS-14', '/browse/OPS-15']);
  assert.ok(words.includes('From 5 finished investigations in OPS. Every run is in Apps → Sherlog.'));
  // two rows of two whatever the gadget's width: four fixed-width tiles wrapped three and one in a half-width column
  const rows = page.all('Inline').filter((i) => i.children.length && i.children.every((c) => c.type === 'Box'));
  assert.deepEqual(rows.map((r) => r.children.length), [2, 2]);
});

test('from 10 judged the accuracy is a 95% interval; under 10 it says too few to say', async () => {
  const ten = Array.from({ length: 10 }, (_, i) => row(`OPS-${i}`, { ...FROM_MONITORING, feedback: { right: i < 7 }, updatedAt: at - i }));
  answer({ 'view:getContext': context('OPS'), gadget: gadget(ten) });
  assert.equal(figuresOf(await openPage('gadget'))[0], '7 of 10 right\nAccuracy here\nLikely 40% to 89% (95% interval)');
  answer({ 'view:getContext': context('OPS'), gadget: gadget(ten.slice(0, 9)) });
  assert.equal(figuresOf(await openPage('gadget'))[0], '7 of 9 right\nAccuracy here\nToo few to say yet: under 10 judged');
});

test('with nothing waiting it says so; past 10 waiting it counts the rest; with no project picked it counts every one', async () => {
  answer({ 'view:getContext': context(), gadget: gadget(SITE.filter((r) => r.issueKey !== 'OPS-14' && r.issueKey !== 'OPS-15'), null) });
  let page = await openPage('gadget');
  assert.deepEqual(calls, [{ key: 'gadget', payload: { project: null } }]);
  assert.match(page.text(), /^No open incident is waiting on a fix check\.$/m);
  assert.match(page.text(), /^From 3 finished investigations in every project you can see\. Every run is in Apps → Sherlog\.$/m);
  const many = Array.from({ length: 12 }, (_, i) => row(`OPS-${20 + i}`, { ...FROM_MONITORING, updatedAt: at - i }));
  answer({ 'view:getContext': context('OPS'), gadget: gadget(many) });
  page = await openPage('gadget');
  assert.match(page.text(), /^Waiting on a fix check: OPS-20, OPS-21, .*, OPS-29, and 2 more\.$/m);
  assert.equal(page.all('Link').length, 10);
});

test('before any investigation has finished it says so, in the project picked or in every one', async () => {
  answer({ 'view:getContext': context('OPS'), gadget: gadget([]) });
  assert.equal((await openPage('gadget')).text(), "No investigation has finished in OPS yet. Sherlog's figures show here once one has.");
  answer({ 'view:getContext': context(), gadget: gadget([], null) });
  assert.equal((await openPage('gadget')).text(), "No investigation has finished in every project you can see yet. Sherlog's figures show here once one has.");
});

test('the gadget says when its figures cannot be read, and while they load', async () => {
  answer({ 'view:getContext': context('OPS'), gadget: { error: 'Sherlog could not read its investigations right now. Try again in a minute.' } });
  assert.deepEqual((await openPage('gadget')).messages().map((m) => [m.appearance, m.text]),
    [['error', 'Sherlog could not read its investigations right now. Try again in a minute.']]);
  answer({ 'view:getContext': context('OPS'), gadget: () => { throw new Error('There was an error invoking the function'); } });
  assert.deepEqual((await openPage('gadget')).messages().map((m) => m.text), ['Sherlog could not be reached. Try again in a minute.']);
  answer({ 'view:getContext': context('OPS'), gadget: () => new Promise(() => {}) });
  assert.equal((await openPage('gadget')).text(), "Loading Sherlog's figures");
  answer({ 'view:getContext': () => new Promise(() => {}) });
  assert.equal((await openPage('gadget')).text(), 'Loading Sherlog');
});

// --- the edit view --------------------------------------------------------------------------------------------------

const PROJECTS = { projects: [{ label: 'Incidents (INC)', value: 'INC' }, { label: 'Operations (OPS)', value: 'OPS' }] };

test('the edit view picks the project, the one saved picked already, and Save hands it to Jira', async () => {
  answer({ 'view:getContext': context('OPS'), 'gadget:projects': PROJECTS, 'view:submit': true });
  const page = await openPage('gadget-edit');
  assert.deepEqual(page.options('Project'), ['Every project you can see', 'Incidents (INC)', 'Operations (OPS)']);
  assert.equal(page.all('Select')[0].props.value.value, 'OPS');
  await page.choose('Project', 'INC');
  await page.click('Save');
  await page.choose('Project', '');
  await page.click('Save');
  assert.deepEqual(submitted, [{ project: 'INC' }, { project: null }]);
  assert.deepEqual(page.messages(), []);
});

test('a gadget with no project saved starts at every project; a project list or a save that fails says so', async () => {
  answer({ 'view:getContext': context(), 'gadget:projects': PROJECTS, 'view:submit': false });
  let page = await openPage('gadget-edit');
  assert.equal(page.all('Select')[0].props.value.label, 'Every project you can see');
  await page.click('Save');
  assert.deepEqual(page.messages().map((m) => m.text), ['The gadget could not be saved. Try again.']);
  answer({ 'view:getContext': context(), 'gadget:projects': { error: 'Jira answered 403 for your projects.' } });
  page = await openPage('gadget-edit');
  assert.deepEqual([page.messages().map((m) => m.text), page.all('Select').length], [['Jira answered 403 for your projects.'], 0]);
  answer({ 'view:getContext': context(), 'gadget:projects': () => { throw new Error('gone'); } });
  assert.deepEqual((await openPage('gadget-edit')).messages().map((m) => m.text), ['Sherlog could not be reached. Try again in a minute.']);
  answer({ 'view:getContext': context(), 'gadget:projects': () => new Promise(() => {}) });
  assert.equal((await openPage('gadget-edit')).text(), 'Loading your projects');
  answer({ 'view:getContext': () => new Promise(() => {}) });
  assert.equal((await openPage('gadget-edit')).text(), "Loading the gadget's settings");
});
