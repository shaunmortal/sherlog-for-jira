// The alert intake on the settings page (src/frontend/intake.jsx), rendered as Forge renders it, each resolver
// answered as src/intake.js answers it: the web trigger's address, the project for new incidents, the secret made and
// shown once, and an Alertmanager receiver to paste, which never holds the secret.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answer, calls, openPage } from './ui-render.js';
import { DEMO_URL } from '../src/settings.js';

const SETTINGS = { url: DEMO_URL, config: null, auto: true, demo: true, nothingStandsOut: false, hasToken: false, gateSeen: null, gate: null };
const URL = 'https://8f2c1a9e-0000-4000-8000-000000000001.hello.atlassian-dev.net/x1/sherlog-intake-a1b2c3';
const SECRET = 'q8V3t1Zr0Kc9Lm2Xp7Wn4Ys6Ab5Cd8Ef0Gh1Ij2Kl3';
const MADE = Date.parse('2026-12-05T09:30:00Z');
const OPENS = { 'settings:get': SETTINGS, 'gate:projects': { projects: [] } };
const [PROJECT, SAVE, MAKE, ROTATE] = ['Project for new incidents', 'Save the project', 'Make the secret', 'Rotate the secret'];
const snippets = (page) => page.all('CodeBlock').map((c) => [c.props.language, c.props.text]);
const RECEIVER = ['receivers:', '  - name: sherlog', '    webhook_configs:', `      - url: ${URL}`, '        send_resolved: true',
  '        http_config:', '          authorization:', '            type: Bearer', '            credentials_file: /etc/alertmanager/sherlog-intake-secret'].join('\n');

test('a Jira admin sees the address, the project, and a receiver for Alertmanager to paste, which reads the secret from a file', async () => {
  answer({ ...OPENS, 'intake:get': { url: URL, projectKey: 'OPS', secretAt: MADE } });
  const page = await openPage('settings');
  assert.match(page.text(), /^Alert intake: Alertmanager, Grafana alerting or scripts\/push-incident\.mjs send alerts, and incidents' 10 minutes, straight to Sherlog inside Atlassian, with no Jira API token\. A firing alert group files one incident in the project below, investigated as any new incident is; a sherlog-incident\/1 document is attached and investigated as an attached file is; the 10 minutes after a rollback check the fix\.$/m);
  assert.match(page.text(), new RegExp(`^Address, to POST to:\\n${URL.replace(/[.]/g, '\\.')}$`, 'm'));
  assert.equal(page.all('Textfield').find((f) => f.props.id?.endsWith('sherlog-intake-project')).props.defaultValue, 'OPS');
  assert.match(page.text(), /^Secret: made 2026-12-05 09:30 UTC\. Rotating makes a new one, and the old one stops working at once\.$/m);
  assert.ok(page.buttons().includes(ROTATE));
  assert.deepEqual(snippets(page), [['yaml', RECEIVER], ['bash', 'export SHERLOG_INTAKE_SECRET=...   # the secret, from where you keep it\n'
    + `npm run push-incident -- --store http://prometheus:9090 --preset kubernetes --to-webtrigger ${URL}`]]);
  assert.doesNotMatch(page.text(), /Copy the secret now/);
});

test('the secret is made with one click and shown once, in a warning; the receiver to paste still never holds it', async () => {
  answer({ ...OPENS, 'intake:get': { url: URL, projectKey: null, secretAt: null }, 'intake:secret': { secret: SECRET, secretAt: MADE } });
  const page = await openPage('settings');
  assert.match(page.text(), /^No secret yet: the intake refuses everything until you make one\.$/m);
  await page.click(MAKE);
  assert.deepEqual(calls.filter((c) => c.key === 'intake:secret').length, 1);
  const shown = page.messages().find((m) => m.title === 'Copy the secret now: Sherlog shows it once');
  assert.equal(shown.appearance, 'warning');
  assert.equal(shown.text, `${SECRET}Keep it where Alertmanager reads it (the file in the receiver below), or in SHERLOG_INTAKE_SECRET for `
    + 'scripts/push-incident.mjs. Callers send it as Authorization: Bearer and the secret.');
  assert.ok(page.buttons().includes(ROTATE));
  assert.match(page.text(), /^Secret: made 2026-12-05 09:30 UTC\./m);
  assert.ok(snippets(page).every(([, text]) => !text.includes(SECRET)));
});

test('the project is saved with its own button, and a refusal or a failure is said', async () => {
  const answers = [{ projectKey: 'INC' }, { error: 'Jira answered 404 for the project NOPE: check its key, and that Sherlog can see it.' }];
  answer({ ...OPENS, 'intake:get': { url: URL, projectKey: null, secretAt: null }, 'intake:save': () => answers.shift(),
    'intake:secret': () => { throw new Error('the resolver is gone'); } });
  const page = await openPage('settings');
  await page.type(PROJECT, 'INC');
  await page.click(SAVE);
  assert.deepEqual(calls.find((c) => c.key === 'intake:save').payload, { project: 'INC' });
  assert.deepEqual(page.messages().at(-1), { title: 'Saved', appearance: 'success', text: 'New incidents from the alert intake are filed in INC.' });
  await page.type(PROJECT, 'NOPE');
  await page.click(SAVE);
  assert.deepEqual(page.messages().at(-1), { title: 'Not saved', appearance: 'error',
    text: 'Jira answered 404 for the project NOPE: check its key, and that Sherlog can see it.' });
  await page.click(MAKE);
  assert.deepEqual(page.messages().at(-1), { title: 'Not saved', appearance: 'error', text: 'No answer from Sherlog. Try again.' });
  assert.ok(page.buttons().includes(MAKE), 'still no secret');
});

test('an address Forge could not give, or settings for someone who is not an admin, are said, with no receiver to paste', async () => {
  answer({ ...OPENS, 'intake:get': { url: null, projectKey: 'OPS', secretAt: MADE } });
  let page = await openPage('settings');
  assert.match(page.text(), /^Sherlog could not get its address from Forge just now\. Open this page again in a minute\.$/m);
  assert.deepEqual(snippets(page), []);
  answer({ ...OPENS, 'intake:get': { error: 'Only a Jira admin can set up the alert intake.' } });
  page = await openPage('settings');
  assert.deepEqual(page.messages().find((m) => m.title === 'The alert intake could not be read'),
    { title: 'The alert intake could not be read', appearance: 'error', text: 'Only a Jira admin can set up the alert intake.' });
  assert.deepEqual(snippets(page), []);
  answer(OPENS); // no answer at all
  page = await openPage('settings');
  assert.match(page.text(), /^Sherlog could not get its address from Forge just now/m);
});

test("in the Forge-only edition the intake comes first, as that edition's way in", async () => {
  answer({ ...OPENS, 'settings:get': { ...SETTINGS, url: '', demo: false, noEgress: true }, 'intake:get': { url: URL, projectKey: 'OPS', secretAt: MADE } });
  const page = await openPage('settings');
  const words = page.text().split('\n');
  const intake = words.findIndex((l) => l.startsWith("This edition's way in. Alert intake:"));
  assert.ok(intake > 0 && intake < words.indexOf('Store URL'), 'above the store field');
  answer({ ...OPENS, 'intake:get': { url: URL, projectKey: 'OPS', secretAt: MADE } });
  const full = (await openPage('settings')).text().split('\n');
  assert.ok(full.findIndex((l) => l.startsWith('Alert intake:')) > full.indexOf('Store URL'), 'the full edition: after its store');
});
