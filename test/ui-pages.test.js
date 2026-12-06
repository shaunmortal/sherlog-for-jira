// The issue's glance (src/frontend/glance.jsx), "Create a demo incident" (create-demo.jsx) and the site's dashboard
// (dashboard.jsx), rendered as Forge renders them, each resolver answered as src/index.js answers it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DONE, FAILED, FROM_MONITORING, HANDED, QUIET, RUNNING, answer, calls, component, egressRefused, egressSet, h, mount, openPage, textOf } from './ui-render.js';
import { DEMO_URL, LOG_TEMPLATE, TEMPLATE } from '../src/settings.js';
import { slim } from '../src/dashboard.js';
import { DEMO_SUMMARY } from '../src/demo.js';

const { CreateDemo } = component('create-demo');

test('the glance is the root cause as a lozenge and one short line: how sure and that code checked its evidence', async () => {
  answer({ get: DONE });
  const glance = await openPage('glance');
  assert.deepEqual(glance.lozenges(), ['Root cause: cache']);
  // a root cause is what broke: neutral, never the green that reads as all good
  assert.deepEqual(glance.all('Lozenge').map((l) => l.props.appearance), ['default']);
  assert.equal(glance.text(), ['Root cause: cache', 'Very likely · evidence checked'].join('\n'));
});

test("the glance of a hand-over says so, with the panel's one line: why, and the suspect to look at first", async () => {
  answer({ get: HANDED });
  const glance = await openPage('glance');
  assert.deepEqual(glance.lozenges(), ['Handed to a person']);
  assert.deepEqual(glance.all('Lozenge').map((l) => l.props.appearance), ['moved']);
  assert.equal(glance.text(), ['Handed to a person', 'The model was under 80% sure, so Sherlog names no cause. Look at cache first.'].join('\n'));
});

test('the glance of a run where nothing stood out says so, and why, in one line', async () => {
  answer({ get: QUIET });
  const glance = await openPage('glance');
  assert.deepEqual(glance.lozenges(), ['Nothing stands out']);
  assert.deepEqual(glance.all('Lozenge').map((l) => l.props.appearance), ['moved']);
  assert.equal(glance.text(), ['Nothing stands out', 'The strongest reading, the CPU of cart, is 6.2 standard deviations above its healthy '
    + 'level, under 10. Sherlog names no root cause and did not ask Claude.'].join('\n'));
});

test("the glance's line ends with what checking the fix found, in a few words; the panel has the rest", async () => {
  answer({ get: { ...FROM_MONITORING, rollbackKey: 'OPS-42',
    fixCheck: { at: Date.now(), cleared: true, service: 'payment', method: 'monitoring', stillAbnormal: [], auto: 'OPS-42' } } });
  assert.equal((await openPage('glance')).text(), ['Root cause: payment', 'Very likely · evidence checked · fix verified'].join('\n'));
});

test("the glance says when only the outage's symptoms stopped, and never that the fix worked", async () => {
  answer({ get: { ...FROM_MONITORING, rollbackKey: 'OPS-42',
    fixCheck: { at: Date.now(), cleared: false, partly: true, service: 'payment', method: 'monitoring', stillAbnormal: ['cache memory'] } } });
  const glance = await openPage('glance');
  assert.match(glance.text(), /^Very likely · evidence checked · symptoms stopped, fix not verified$/m);
  assert.doesNotMatch(glance.text(), /fix worked|fix verified/);
});

test('the glance before any run, during one, after a failed one, and while it reads', async () => {
  answer({ get: {} }); // what the bridge hands back for "no run yet"
  assert.equal((await openPage('glance')).text(), 'Not investigated yet. Investigate it from the Sherlog panel.');
  answer({ get: RUNNING });
  assert.equal((await openPage('glance')).text(), 'Sherlog is investigating. The verdict appears here when it is done.');
  answer({ get: FAILED });
  assert.equal((await openPage('glance')).text(), `The last run failed: ${FAILED.error}`);
  answer({ get: () => new Promise(() => {}) });
  assert.equal((await openPage('glance')).text(), "Reading Sherlog's verdict");
});

test('a demo incident is created in this project, and its key is linked', async () => {
  answer({ 'demo:create': { key: 'OPS-43', summary: DEMO_SUMMARY } });
  const demo = await mount(h(CreateDemo));
  assert.ok(!calls.some((c) => c.key === 'demo:projects'), 'in a panel, nobody picks a project');
  await demo.click('Create a demo incident');
  assert.deepEqual(calls.find((c) => c.key === 'demo:create').payload, {});
  assert.deepEqual(demo.messages(), [{ title: 'Created OPS-43', appearance: 'success',
    text: 'Sherlog is investigating it from its demo store; the verdict is there in about a minute. Open OPS-43' }]);
  assert.equal(demo.all('Link')[0].props.href, '/browse/OPS-43');
});

test('a demo incident filed but not investigated is a warning that says why', async () => {
  const refused = "This site has used its 30 investigations for today. Try again tomorrow.";
  answer({ 'demo:create': { key: 'OPS-43', summary: DEMO_SUMMARY, refused } });
  const demo = await mount(h(CreateDemo));
  await demo.click('Create a demo incident');
  assert.deepEqual(demo.messages().map((m) => [m.title, m.appearance, m.text]), [['Created OPS-43', 'warning', `${refused} Open OPS-43`]]);
});

test('a demo incident Jira refuses is an error, and the button stays to try again', async () => {
  answer({ 'demo:create': { error: 'Jira refused the demo incident (400): Summary is required.' } });
  const demo = await mount(h(CreateDemo));
  await demo.click('Create a demo incident');
  assert.deepEqual(demo.messages(), [{ title: undefined, appearance: 'error', text: 'Jira refused the demo incident (400): Summary is required.' }]);
  assert.ok(!demo.isDisabled('Create a demo incident'));
  answer({ 'demo:create': () => { throw new Error('There was an error invoking the function'); } });
  await demo.click('Create a demo incident');
  assert.deepEqual(demo.messages().map((m) => m.text), ['The demo incident could not be created. Try again in a minute.']);
});

test('from the dashboard a person picks the project first', async () => {
  answer({ 'demo:projects': { projects: [{ label: 'Operations (OPS)', value: 'OPS' }, { label: 'Web (WEB)', value: 'WEB' }] },
    'demo:create': { key: 'WEB-7', summary: DEMO_SUMMARY } });
  const demo = await mount(h(CreateDemo, { pickProject: true }));
  assert.deepEqual(demo.options('Project'), ['Operations (OPS)', 'Web (WEB)']);
  assert.ok(demo.isDisabled('Create a demo incident'));
  await demo.choose('Project', 'WEB');
  await demo.click('Create a demo incident');
  assert.deepEqual(calls.find((c) => c.key === 'demo:create').payload, { project: 'WEB' });
  assert.equal(demo.messages()[0].title, 'Created WEB-7');
});

test('with no project to file in, the dashboard says so and cannot create one', async () => {
  answer({ 'demo:projects': { projects: [] } });
  const demo = await mount(h(CreateDemo, { pickProject: true }));
  assert.match(demo.text(), /^You can't create work items in any project, so there is nowhere to file it\.$/m);
  assert.ok(demo.isDisabled('Create a demo incident'));
});

const at = Date.UTC(2026, 11, 4, 14, 2);
const MINUTE = 60_000;
/** 'dashboard': every stored run slimmed as src/index.js slims it, with the summary of an issue the viewer can see and
    when it was created in Jira. */
const SITE = [
  { ...slim('run:OPS-12', { ...FROM_MONITORING, rollbackKey: 'OPS-42', updatedAt: at,
    fixCheck: { at, cleared: true, service: 'payment', method: 'monitoring', stillAbnormal: [] },
    pirUrl: 'https://acme.atlassian.net/wiki/spaces/OPS/pages/98411' }), summary: 'Checkout failing for some shoppers', created: at - 6 * MINUTE },
  { ...slim('run:OPS-9', { ...DONE, feedback: { right: true, cause: null, at }, updatedAt: at - 60_000 }), summary: 'Trying Sherlog on the sample',
    created: at - 2 * 24 * 60 * MINUTE },
  { ...slim('run:LAB-3', { kind: 'moriarty', phase: 'done', updatedAt: at - 120_000,
    verdict: { answer: null, escalation: 'confidence 55% is below 80%', causes: [{ service: 'catalog', confidence: 0.55 }] },
    rollback: { service: 'catalog', proves: false, stillAlarming: ['frontend'] },
    duel: { sherlogWon: false, score: { sherlog: 3, moriarty: 4 } }, truth: { root: 'cart', fault: 'cpu', aiRight: false } }),
    summary: 'Moriarty duel', created: at - 3 * MINUTE },
  { ...slim('run:OPS-15', RUNNING), summary: 'Search is slow', created: at },
];

/** The dashboard's tiles: the boxes that open with a number or a word, each as its lines. */
const tilesOf = (page) => page.all('Box').filter((b) => b.children[0]?.children?.[0]?.props?.as === 'h2').map((t) => page.within(t).text());

test("the dashboard opens with the leader's view: accuracy here, incident to verdict, hand-overs and fixes, each in words", async () => {
  answer({ dashboard: { runs: SITE }, 'demo:projects': { projects: [] } });
  const page = await openPage('dashboard');
  assert.deepEqual(tilesOf(page), [
    "2 of 3 right\nAccuracy here\nToo few to say yet: under 10 judged. Judged by the team's word on 1, fix checks on 1, lab rollbacks on 1.",
    "6 min\nIncident to verdict (median)\nSlowest 6 min, OPS-12. Timed from the incident's creation in Jira to Sherlog's verdict, over 1 incident from monitoring or a file.",
    '1 of 3\nHanded to a person\nSherlog named the cause on its own in 2. It hands over when under 80% sure, or when its evidence fails the check.',
    "1 of 1\nFixes verified\nAfter the team's rollback. 1 rollback requested through Sherlog.",
  ]);
  const words = page.text();
  assert.ok(words.includes('Practice: the first suspect was right in 0 of 1 lab drills and demos where the truth is known. Sherlog vs Moriarty: 3 : 4.'));
  assert.ok(words.includes('3 investigations finished, 1 running now.'));
  // calm: the tiles, then the table, then the demo; nothing above the tiles but the page's one line
  assert.ok(words.indexOf('Accuracy here') < words.indexOf('OPS-12'));
  assert.ok(words.indexOf('OPS-15') < words.indexOf('See the whole loop on a demo incident'));
  assert.doesNotMatch(words, /\bn\/a\b|\b0 of 0\b/);
});

test('with one sample, every tile says in words what there is not yet, never "0 of 0"; every tile has one width', async () => {
  answer({ dashboard: { runs: [{ ...slim('run:OPS-9', DONE), summary: 'Trying Sherlog', created: at }] }, 'demo:projects': { projects: [] } });
  const page = await openPage('dashboard');
  assert.deepEqual(tilesOf(page).map((t) => t.split('\n').slice(0, 2)), [
    ['Not judged yet', 'Accuracy here'], ['No incidents timed yet', 'Incident to verdict (median)'], ['0 of 1', 'Handed to a person'],
    ['None checked yet', 'Fixes verified'],
  ]);
  assert.doesNotMatch(page.text(), /\b0 of 0\b|Practice|Named more than once/);
  const widths = new Set(page.all('Box').filter((b) => b.children[0]?.children?.[0]?.props?.as === 'h2').map((t) => t.props.xcss.width));
  assert.equal(widths.size, 1);
  assert.match([...widths][0], /^\d+px$/);
});

test('services named as the root cause more than once are listed, with how often and whether the fix cleared it', async () => {
  const again = (key, ago, extra) => ({ ...slim(`run:${key}`, { ...FROM_MONITORING, updatedAt: at - ago * MINUTE, ...extra }), summary: key });
  answer({ dashboard: { runs: [again('OPS-30', 0, { fixCheck: { cleared: false } }), again('OPS-31', 60, { fixCheck: { cleared: true } }),
    again('OPS-32', 120, {}), ...SITE] }, 'demo:projects': { projects: [] } });
  const page = await openPage('dashboard');
  const words = page.text();
  assert.ok(page.headings().includes('Named more than once'));
  assert.ok(words.includes('payment: root cause of 4 incidents · the fix cleared it 2 of 3 times it was checked'), words);
  assert.ok(words.indexOf('Named more than once') > words.indexOf('Fixes verified'));
  assert.ok(words.indexOf('Named more than once') < words.indexOf('OPS-30\n'));
});

test("a fix check whose symptoms stopped is counted apart from the fixes verified, and its row says so, amber", async () => {
  const partly = { ...slim('run:OPS-14', { ...FROM_MONITORING, rollbackKey: 'OPS-44', updatedAt: at + 60_000,
    fixCheck: { at, cleared: false, partly: true, service: 'payment', method: 'monitoring', stillAbnormal: ['cache memory'] } }),
  summary: 'Payments slow after the deploy' };
  answer({ dashboard: { runs: [partly, ...SITE] }, 'demo:projects': { projects: [] } });
  const page = await openPage('dashboard');
  assert.ok(tilesOf(page).includes("1 of 2\nFixes verified\nAfter the team's rollback. 2 rollbacks requested through Sherlog; symptoms stopped in 1, not verified."));
  const [first] = page.all('Row');
  assert.deepEqual(page.within(first).text().split('\n').slice(0, 5),
    ['OPS-14', 'Payments slow after the deploy', 'Your monitoring', 'payment · very likely', 'Symptoms stopped']);
  assert.deepEqual(page.within(first).all('Lozenge').map((l) => [l.props.appearance, textOf(l)]),
    [['default', 'payment · very likely'], ['moved', 'Symptoms stopped']]);
});

test('runs where nothing stood out are counted apart from hand-overs, and their row says so', async () => {
  answer({ dashboard: { runs: [{ ...slim('run:OPS-20', QUIET), summary: 'Pager went off' }, ...SITE] }, 'demo:projects': { projects: [] } });
  const page = await openPage('dashboard');
  assert.ok(tilesOf(page).includes('1 of 4\nHanded to a person\nSherlog named the cause on its own in 2; nothing stood out in 1. '
    + 'It hands over when under 80% sure, or when its evidence fails the check.'));
  const [first] = page.all('Row').map((r) => page.within(r).text().split('\n'));
  assert.deepEqual(first.slice(0, 5), ['OPS-20', 'Pager went off', 'Your monitoring', 'Nothing stands out', 'Nothing to roll back']);
});

test('the dashboard has one row per investigation: the issue, what ran, the verdict, the proof, the team and the review, each in words', async () => {
  answer({ dashboard: { runs: SITE }, 'demo:projects': { projects: [] } });
  const page = await openPage('dashboard');
  const rows = page.all('Row').map((r) => page.within(r).text().split('\n'));
  assert.deepEqual(rows.map((r) => r.slice(0, -1)), [
    ['OPS-12', 'Checkout failing for some shoppers', 'Your monitoring', 'payment · very likely', 'Fix verified', 'Not judged yet', 'Open'],
    ['OPS-9', 'Trying Sherlog on the sample', 'Sample outage', 'cache · very likely', 'A sample: nothing to roll back', 'Confirmed', 'Not written yet'],
    ['LAB-3', 'Moriarty duel', 'Moriarty duel', 'Handed to a person · first suspect catalog', 'Outage kept going', 'Missed: the lab broke cart',
      'Not written yet'],
    ['OPS-15', 'Search is slow', 'Sample outage', 'Working…', 'Waiting for the verdict', 'No verdict yet', 'No verdict yet'],
  ]);
  assert.equal(rows[0].at(-1), new Date(at).toLocaleString());
  // the verdict's colour: a root cause neutral, a hand-over amber, a run still working neutral; green is only for proof,
  // and a row with no proof says why in plain words, not in a lozenge
  const looks = page.all('Row').map((r) => page.within(r).all('Lozenge').map((l) => [l.props.appearance, textOf(l)]));
  assert.deepEqual(looks, [
    [['default', 'payment · very likely'], ['success', 'Fix verified']],
    [['default', 'cache · very likely']],
    [['moved', 'Handed to a person · first suspect catalog'], ['removed', 'Outage kept going']],
    [['default', 'Working…']],
  ]);
  assert.deepEqual(page.all('Link').filter((l) => l.props.href.startsWith('/browse/')).map((l) => l.props.href),
    ['/browse/OPS-12', '/browse/OPS-9', '/browse/LAB-3', '/browse/OPS-15']);
});

test("the dashboard's table keeps a width its words fit and scrolls in a box of its own on a narrow screen; no lozenge in it is cut at UI Kit's 200 px", async () => {
  answer({ dashboard: { runs: SITE }, 'demo:projects': { projects: [] } });
  const page = await openPage('dashboard');
  assert.deepEqual(page.wideTables(), [{ label: 'Sherlog investigations on this site', scroll: { overflowX: 'auto', position: 'relative' },
    minWidth: '1000px', widths: [12, 10, 30, 14, 10, 9, 15] }]);
  const [table] = page.all('DynamicTable');
  const lozenges = page.within(table).all('Lozenge');
  assert.ok(lozenges.length >= 4);
  assert.deepEqual([...new Set(lozenges.map((l) => l.props.maxWidth))], [320]);
});

test('with no investigations the dashboard says so and points to the demo', async () => {
  answer({ dashboard: { runs: [] }, 'demo:projects': { projects: [{ label: 'Operations (OPS)', value: 'OPS' }] } });
  const page = await openPage('dashboard');
  const [empty] = page.all('EmptyState');
  assert.equal(empty.props.header, 'No investigations yet');
  assert.ok(page.headings().includes('See the whole loop on a demo incident'));
  assert.deepEqual(page.all('Row'), []);
});

test('the dashboard says when its investigations cannot be read', async () => {
  answer({ dashboard: { error: 'Sherlog could not read its investigations right now. Try again in a minute.' }, 'demo:projects': { projects: [] } });
  let page = await openPage('dashboard');
  assert.deepEqual(page.messages().map((m) => [m.appearance, m.text]),
    [['error', 'Sherlog could not read its investigations right now. Try again in a minute.']]);
  answer({ dashboard: () => { throw new Error('There was an error invoking the function'); }, 'demo:projects': { projects: [] } });
  page = await openPage('dashboard');
  assert.deepEqual(page.messages().map((m) => m.text), ['Sherlog could not be reached. Try again in a minute.']);
});

test('on the settings page "nothing stands out" is off until an admin turns it on, with what it has meant beside it', async () => {
  answer({ 'settings:get': { url: DEMO_URL, config: null, auto: true, demo: true, nothingStandsOut: false, hasToken: false },
    'settings:save': { saved: true, demo: true } });
  const page = await openPage('settings');
  const label = 'Say when nothing stands out, without asking Claude';
  assert.equal(page.isOn(label), false);
  assert.match(page.text(), /^Off unless you turn it on\. Sherlog says nothing stands out, .* it said so wrongly for 188 of 240\. Turn it on only where your incidents' start times are exact\./m);
  await page.toggle(label);
  assert.equal(page.isOn(label), true);
  await page.click('Save');
  assert.equal(calls.find((c) => c.key === 'settings:save').payload.nothingStandsOut, true);
  answer({ 'settings:get': { url: DEMO_URL, config: null, auto: true, demo: true, nothingStandsOut: true, hasToken: false } });
  assert.equal((await openPage('settings')).isOn(label), true);
});

const DEMO_SETTINGS = { url: DEMO_URL, config: null, auto: true, demo: true, nothingStandsOut: false, hasToken: false };

test('the settings page says when the resolve gate was last seen working, and until then nothing of it', async () => {
  answer({ 'settings:get': { ...DEMO_SETTINGS, gateSeen: null } });
  assert.doesNotMatch((await openPage('settings')).text(), /seen working/);
  const seen = (ago, result, issueKey = 'INC-12') => answer({ 'settings:get': { ...DEMO_SETTINGS, gateSeen: { issueKey, at: Date.now() - ago, result } } });
  seen(2 * 3_600_000 + 60_000, false);
  assert.match((await openPage('settings')).text(), /^Resolve gate: seen working on INC-12, 2 hours ago\. It kept the work item open\.$/m);
  seen(3 * 60_000, true, 'OPS-7');
  assert.match((await openPage('settings')).text(), /^Resolve gate: seen working on OPS-7, 3 minutes ago\. It let the transition through\.$/m);
  seen(26 * 3_600_000, true);
  assert.match((await openPage('settings')).text(), /^Resolve gate: seen working on INC-12, 1 day ago\./m);
  seen(5_000, true, null); // no work item key in Jira's call
  assert.match((await openPage('settings')).text(), /^Resolve gate: seen working, just now\. It let the transition through\.$/m);
});

test("the resolve gate's stricter mode is off until an admin turns it on, and is saved with the settings", async () => {
  answer({ 'settings:get': { ...DEMO_SETTINGS, gateSeen: null }, 'settings:save': { saved: true, demo: true } });
  const page = await openPage('settings');
  const [closed, separate] = ['Resolve gate: fail closed', 'Resolve gate: separation of duties'];
  assert.deepEqual([page.isOn(closed), page.isOn(separate)], [false, false]);
  assert.match(page.text(), /^Off unless you turn it on\. When Sherlog cannot read its record of a work item, the gate keeps it open instead of letting it through\. Sherlog must still read this setting: if it cannot, it lets the transition through\.$/m);
  assert.match(page.text(), /^Off unless you turn it on\. A sign-off without the fix check then counts only when someone else resolves the incident\. Jira's record of the sign-off's comment says who signed off; if Jira cannot be asked, fail closed decides\.$/m);
  await page.toggle(closed);
  await page.toggle(separate);
  await page.click('Save');
  const saved = calls.find((c) => c.key === 'settings:save').payload;
  assert.deepEqual([saved.gateFailsClosed, saved.gateSeparateDuties], [true, true]);
  answer({ 'settings:get': { ...DEMO_SETTINGS, gateFailsClosed: true, gateSeparateDuties: false, gateSeen: null } });
  const again = await openPage('settings');
  assert.deepEqual([again.isOn(closed), again.isOn(separate)], [true, false]);
});

// --- the optional Loki beside a team's store --------------------------------------------------------------------------

const TEAM_SETTINGS = { url: 'https://prom.example.com', config: TEMPLATE, auto: true, demo: false, nothingStandsOut: false, hasToken: false,
  lokiUrl: '', lokiQuery: '', hasLokiToken: false, gateSeen: null };
const [LOKI_URL, LOKI_TOKEN, LOGQL] = ['Loki URL (optional)', 'Loki token (optional)', 'LogQL for each service'];
const field = (page, id) => [...page.all('Textfield'), ...page.all('TextArea')].find((f) => f.props.id.endsWith(`-${id}`)); // Forge prefixes ids
const approved = () => egressSet.flatMap((s) => s.egresses.map((e) => [e.key, e.configured.map((c) => c.domain)]));

test("a team's store offers Loki; its token and LogQL show once a URL is typed, are saved with the settings, and Loki's address is approved on its own", async () => {
  answer({ 'settings:get': TEAM_SETTINGS, 'settings:save': { saved: true, demo: false } });
  const page = await openPage('settings');
  assert.ok(page.texts('Label').includes(LOKI_URL));
  assert.ok(!page.texts('Label').includes(LOKI_TOKEN) && !page.texts('Label').includes(LOGQL));
  assert.match(page.text(), /^With Grafana Loki, Sherlog also reads the warning and error lines each service logged in those 10 minutes, up to just after the alarm, for Claude beside the metrics\. If Loki cannot be read, the run goes on with the metrics and says so\. Leave it empty to read metrics only\.$/m);
  await page.type(LOKI_URL, 'https://logs-prod-012.grafana.net/');
  assert.ok(page.texts('Label').includes(LOKI_TOKEN) && page.texts('Label').includes(LOGQL));
  assert.equal(field(page, 'sherlog-loki-query').props.defaultValue, LOG_TEMPLATE);
  assert.equal(field(page, 'sherlog-loki-token').props.placeholder, 'Leave empty if Loki needs none');
  assert.match(page.text(), /^\$service is replaced by each service's name, as your queries' service label holds it\. .* at most 500 a service and 1,000 in all, each cut to 500 characters\.$/m);
  await page.type(LOKI_TOKEN, '42:glc_token');
  await page.click('Save');
  const saved = calls.find((c) => c.key === 'settings:save').payload;
  assert.deepEqual([saved.lokiUrl, saved.lokiQuery, saved.lokiToken], ['https://logs-prod-012.grafana.net/', LOG_TEMPLATE, '42:glc_token']);
  assert.deepEqual(approved(), [['monitoring-store', ['https://prom.example.com']], ['logs-store', ['https://logs-prod-012.grafana.net']]]);
  assert.equal(field(page, 'sherlog-loki-token').props.defaultValue, ''); // the token typed is not kept on the page
  // the demo store reads no logs: no Loki to give
  answer({ 'settings:get': { ...TEAM_SETTINGS, url: DEMO_URL, config: null, demo: true } });
  assert.ok(!(await openPage('settings')).texts('Label').includes(LOKI_URL));
});

test('a Loki URL or LogQL that cannot work is shown beside its field, and nothing is sent or approved', async () => {
  answer({ 'settings:get': TEAM_SETTINGS });
  const page = await openPage('settings');
  await page.type(LOKI_URL, 'http://logs.example.com');
  await page.click('Save');
  assert.deepEqual(page.texts('ErrorMessage'), ['The Loki URL must start with https:// and hold no user name or password.']);
  await page.type(LOKI_URL, 'https://logs.example.com');
  await page.type(LOGQL, '{app="cart"} |= "error"');
  await page.click('Test connection');
  assert.deepEqual(page.texts('ErrorMessage'), ['Give the LogQL with $service where each service\'s name goes, such as {service_name="$service"}.']);
  assert.deepEqual([calls.map((c) => c.key), egressSet], [['settings:get', 'gate:projects', 'intake:get', 'guard:get', 'record:key'], []]);
});

test("Test connection says what Loki gave, or that it could not be read; a refused approval for Loki's address stops it", async () => {
  const saved = { ...TEAM_SETTINGS, lokiUrl: 'https://logs.example.com', lokiQuery: '{app="$service"}', hasLokiToken: true };
  answer({ 'settings:get': saved, 'settings:test': { services: ['api', 'db'], alarm: false, labels: [], logs: { lines: 3, services: ['api', 'db'] } } });
  let page = await openPage('settings');
  assert.equal(field(page, 'sherlog-loki-query').props.defaultValue, '{app="$service"}');
  assert.equal(field(page, 'sherlog-loki-token').props.placeholder, 'A token is saved; type a new one to replace it');
  await page.click('Test connection');
  assert.deepEqual(page.messages().at(-1), { title: 'Connected: 2 services', appearance: 'success',
    text: "No alarm in the last 10 minutes: all quiet. Loki: 3 warning and error lines in the last 10 minutes from api, db. A run reads every service's." });
  answer({ 'settings:get': saved, 'settings:test': { services: ['api'], alarm: false, labels: [], logs: { lines: 1, services: ['api'] } } });
  page = await openPage('settings');
  await page.click('Test connection');
  assert.match(page.messages().at(-1).text, / Loki: 1 warning and error line in the last 10 minutes from api\./);
  answer({ 'settings:get': saved, 'settings:test': { services: ['api'], alarm: false, labels: [], logs: { error: 'Loki answered 401: check its token in Sherlog settings.' } } });
  page = await openPage('settings');
  await page.click('Test connection');
  assert.deepEqual(page.messages().at(-1), { title: 'Connected: 1 services', appearance: 'warning',
    text: 'No alarm in the last 10 minutes: all quiet. Loki could not be read: Loki answered 401: check its token in Sherlog settings. Until it can, runs read the metrics alone.' });
  answer({ 'settings:get': saved });
  egressRefused.add('logs-store');
  page = await openPage('settings');
  await page.click('Test connection');
  assert.deepEqual(page.messages().at(-1), { title: 'Sherlog may not reach Loki', appearance: 'error',
    text: 'Atlassian did not allow the connection (The admin cancelled the dialog). Only a Jira admin can approve it.' });
  assert.deepEqual(calls.map((c) => c.key), ['settings:get', 'gate:projects', 'intake:get', 'guard:get', 'record:key']);
});

test('Test connection says which kinds of change Sherlog can name as the deploy: each found, not found, or not read', async () => {
  const changes = [{ kind: 'replicaset', words: 'Kubernetes ReplicaSets', found: true }, { kind: 'argocd', words: 'Argo CD sync metrics', found: true },
    { kind: 'flux', words: 'Flux revisions', found: false }, { kind: 'helm', words: 'Helm release revisions', found: null }];
  answer({ 'settings:get': TEAM_SETTINGS, 'settings:test': { services: ['api', 'db'], alarm: false, labels: [], changes } });
  const page = await openPage('settings');
  await page.click('Test connection');
  assert.deepEqual(page.messages().at(-1), { title: 'Connected: 2 services', appearance: 'success',
    text: 'No alarm in the last 10 minutes: all quiet. To name the deploy to roll back, Sherlog looks for each of these. Kubernetes '
      + 'ReplicaSets: found. Argo CD sync metrics: found. Flux revisions: not found. Helm release revisions: could not be read.' });
  assert.match(page.text(), /an Argo CD sync, a Flux revision or a Helm release revision, each only if your store has its metrics\./);
});

test('a mapping of services to the names they are deployed under that cannot work is shown beside the queries, and nothing is sent', async () => {
  answer({ 'settings:get': { ...TEAM_SETTINGS, config: { ...TEMPLATE, app_names: { api: 'Shop API' } } } });
  const page = await openPage('settings');
  await page.click('Save');
  assert.deepEqual(page.texts('ErrorMessage'), ['"app_names" must map each service to the name of its Argo CD Application, Flux Kustomization '
    + 'or HelmRelease, or Helm release, in lower case, such as {"checkout": "shop-checkout"}.']);
  assert.ok(!calls.some((c) => c.key === 'settings:save'));
});
