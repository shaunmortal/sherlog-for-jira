// The issue's glance (src/frontend/glance.jsx), "Create a demo incident" (create-demo.jsx) and the site's dashboard
// (dashboard.jsx), rendered as Forge renders them, each resolver answered as src/index.js answers it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DONE, FAILED, FROM_MONITORING, HANDED, QUIET, RUNNING, answer, calls, component, egressRefused, egressSet, h, mount, openPage, textOf } from './ui-render.js';
import { DEMO_URL, LOG_TEMPLATE, TEMPLATE } from '../src/settings.js';
import { slim } from '../src/dashboard.js';
import { DEMO_SUMMARY } from '../src/demo.js';

const { CreateDemo } = component('create-demo');

test('the glance shows the root cause as a lozenge, the one-line verdict, and where the rest is', async () => {
  answer({ get: DONE });
  const glance = await openPage('glance');
  assert.deepEqual(glance.lozenges(), ['Root cause: cache']);
  // a root cause is what broke: neutral, never the green that reads as all good
  assert.deepEqual(glance.all('Lozenge').map((l) => l.props.appearance), ['default']);
  assert.equal(glance.text(), ['Root cause: cache',
    'Root cause: cache, very likely. Plain code checked its evidence, and it explains all 4 abnormal services.',
    'The evidence, what was ruled out and the drafts are in the Sherlog panel.'].join('\n'));
});

test("the glance of a hand-over says so, with the reason and the first suspect", async () => {
  answer({ get: HANDED });
  const glance = await openPage('glance');
  assert.deepEqual(glance.lozenges(), ['Handed to a person']);
  assert.deepEqual(glance.all('Lozenge').map((l) => l.props.appearance), ['moved']);
  assert.match(glance.text(), /^Handed to a person: the model was under 80% sure, so Sherlog names no cause\. Look at cache first: unsure \(the model said 70%\)\. /m);
});

test('the glance of a run where nothing stood out says so, and why', async () => {
  answer({ get: QUIET });
  const glance = await openPage('glance');
  assert.deepEqual(glance.lozenges(), ['Nothing stands out']);
  assert.deepEqual(glance.all('Lozenge').map((l) => l.props.appearance), ['moved']);
  assert.match(glance.text(), /^Nothing stands out: the strongest reading, the CPU of cart, is 6\.2 standard deviations above its healthy level, under 10\. /m);
  assert.equal(glance.text().split('\n').at(-1), 'The first look, and the way to have Claude investigate anyway, are in the Sherlog panel.');
});

test("the glance says what checking the fix found", async () => {
  answer({ get: { ...FROM_MONITORING, rollbackKey: 'OPS-42',
    fixCheck: { at: Date.now(), cleared: true, service: 'payment', method: 'monitoring', stillAbnormal: [], auto: 'OPS-42' } } });
  const glance = await openPage('glance');
  assert.match(glance.text(), /^Checked by itself when OPS-42 was resolved\. After the team rolled back payment, every reading is back to normal: the fix worked\.$/m);
});

test("the glance says when only the outage's symptoms stopped, and what is still abnormal elsewhere", async () => {
  answer({ get: { ...FROM_MONITORING, rollbackKey: 'OPS-42',
    fixCheck: { at: Date.now(), cleared: false, partly: true, service: 'payment', method: 'monitoring', stillAbnormal: ['cache memory'] } } });
  const glance = await openPage('glance');
  assert.match(glance.text(), /^After the team rolled back payment, the outage's symptoms stopped and payment is back to normal: no latency or error rate is abnormal\. Still abnormal elsewhere: cache memory\. Check those before resolving\.$/m);
  assert.doesNotMatch(glance.text(), /fix worked|verified/);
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
/** 'dashboard': every stored run slimmed as src/index.js slims it, with the summary of an issue the viewer can see. */
const SITE = [
  { ...slim('run:OPS-12', { ...FROM_MONITORING, rollbackKey: 'OPS-42', updatedAt: at,
    fixCheck: { at, cleared: true, service: 'payment', method: 'monitoring', stillAbnormal: [] },
    pirUrl: 'https://acme.atlassian.net/wiki/spaces/OPS/pages/98411' }), summary: 'Checkout failing for some shoppers' },
  { ...slim('run:OPS-9', { ...DONE, feedback: { right: true, cause: null, at }, updatedAt: at - 60_000 }), summary: 'Trying Sherlog on the sample' },
  { ...slim('run:LAB-3', { kind: 'moriarty', phase: 'done', updatedAt: at - 120_000,
    verdict: { answer: null, escalation: 'confidence 55% is below 80%', causes: [{ service: 'catalog', confidence: 0.55 }] },
    rollback: { service: 'catalog', proves: false, stillAlarming: ['frontend'] },
    duel: { sherlogWon: false, score: { sherlog: 3, moriarty: 4 } }, truth: { root: 'cart', fault: 'cpu', aiRight: false } }),
    summary: 'Moriarty duel' },
  { ...slim('run:OPS-15', RUNNING), summary: 'Search is slow' },
];

test('the dashboard totals say what each number is out of', async () => {
  answer({ dashboard: { runs: SITE }, 'demo:projects': { projects: [] } });
  const page = await openPage('dashboard');
  const totals = page.text();
  for (const stat of [
    '3\nInvestigations\n1 running now',
    '2 of 3\nAnswered by Sherlog\n1 handed to a person (under 80% sure, or unverified)',
    '0 of 1\nRight where the truth is known',
    '0 of 1\nProved by a real rollback\nthe outage stopped',
    '1 of 1\nFixes verified\nafter the team\'s rollback',
    '1 of 1\nConfirmed by the team',
    '3 : 4\nSherlog vs Moriarty\nduels on the real system',
  ]) assert.ok(totals.includes(stat), stat);
});

/** The dashboard's tiles: the boxes that open with a number. */
const tilesOf = (page) => page.all('Box').filter((b) => b.children[0]?.children?.[0]?.props?.as === 'h2');

test('a tile with nothing to count yet is hidden, never "0 of 0"; every tile has one width', async () => {
  answer({ dashboard: { runs: [slim('run:OPS-9', DONE)] }, 'demo:projects': { projects: [] } }); // one sample, nobody's word yet
  const page = await openPage('dashboard');
  const tiles = tilesOf(page).map((t) => page.within(t).text());
  assert.deepEqual(tiles, ['1\nInvestigations\nfinished', '1 of 1\nAnswered by Sherlog\n0 handed to a person (under 80% sure, or unverified)']);
  assert.doesNotMatch(page.text(), /\b0 of 0\b/);

  answer({ dashboard: { runs: SITE }, 'demo:projects': { projects: [] } });
  const full = tilesOf(await openPage('dashboard'));
  assert.equal(full.length, 7, 'with data, every tile shows');
  const widths = new Set(full.map((t) => t.props.xcss.width));
  assert.equal(widths.size, 1);
  assert.match([...widths][0], /^\d+px$/);
});

test("a fix check whose symptoms stopped is counted apart from the fixes verified, and its row says so, amber", async () => {
  const partly = { ...slim('run:OPS-14', { ...FROM_MONITORING, rollbackKey: 'OPS-44', updatedAt: at + 60_000,
    fixCheck: { at, cleared: false, partly: true, service: 'payment', method: 'monitoring', stillAbnormal: ['cache memory'] } }),
  summary: 'Payments slow after the deploy' };
  answer({ dashboard: { runs: [partly, ...SITE] }, 'demo:projects': { projects: [] } });
  const page = await openPage('dashboard');
  assert.ok(page.text().includes("1 of 2\nFixes verified\nafter the team's rollback; symptoms stopped in 1, not verified"));
  const [first] = page.all('Row');
  assert.deepEqual(page.within(first).text().split('\n').slice(0, 5),
    ['OPS-14', 'Payments slow after the deploy', 'Your monitoring', 'payment · very likely', 'Symptoms stopped']);
  assert.deepEqual(page.within(first).all('Lozenge').map((l) => [l.props.appearance, textOf(l)]),
    [['default', 'payment · very likely'], ['moved', 'Symptoms stopped']]);
});

test('runs where nothing stood out are counted apart from hand-overs, and their row says so', async () => {
  answer({ dashboard: { runs: [{ ...slim('run:OPS-20', QUIET), summary: 'Pager went off' }, ...SITE] }, 'demo:projects': { projects: [] } });
  const page = await openPage('dashboard');
  assert.ok(page.text().includes('2 of 4\nAnswered by Sherlog\n1 handed to a person (under 80% sure, or unverified); nothing stood out in 1'));
  const [first] = page.all('Row').map((r) => page.within(r).text().split('\n'));
  assert.deepEqual(first.slice(0, 4), ['OPS-20', 'Pager went off', 'Your monitoring', 'Nothing stands out']);
});

test('the dashboard has one row per investigation: the issue, what ran, the verdict, the proof, the team and the review', async () => {
  answer({ dashboard: { runs: SITE }, 'demo:projects': { projects: [] } });
  const page = await openPage('dashboard');
  const rows = page.all('Row').map((r) => page.within(r).text().split('\n'));
  assert.deepEqual(rows.map((r) => r.slice(0, -1)), [
    ['OPS-12', 'Checkout failing for some shoppers', 'Your monitoring', 'payment · very likely', 'Fix verified', 'Not reviewed', 'Open'],
    ['OPS-9', 'Trying Sherlog on the sample', 'Sample outage', 'cache · very likely', 'n/a', 'Confirmed', 'n/a'],
    ['LAB-3', 'Moriarty duel', 'Moriarty duel', 'Handed to a person · first suspect catalog', 'Outage kept going', 'n/a: the lab knows the truth', 'n/a'],
    ['OPS-15', 'Search is slow', 'Sample outage', 'Working…', 'n/a', 'Not reviewed', 'n/a'],
  ]);
  assert.equal(rows[0].at(-1), new Date(at).toLocaleString());
  // the verdict's colour: a root cause neutral, a hand-over amber, a run still working neutral; green is only for proof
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

test('the settings page says when the resolve gate was last seen working, and until then how to add it', async () => {
  answer({ 'settings:get': { ...DEMO_SETTINGS, gateSeen: null } });
  assert.match((await openPage('settings')).text(), /^Resolve gate: not seen yet\. To keep incidents open until the fix is verified, add it to your incident workflow: edit the workflow your incidents use, select the transition that resolves them, add a validator, pick Sherlog fix check, and publish the workflow\.$/m);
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
  assert.deepEqual([calls.map((c) => c.key), egressSet], [['settings:get'], []]);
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
  assert.deepEqual(calls.map((c) => c.key), ['settings:get']);
});
