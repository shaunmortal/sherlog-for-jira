// The deploy guard on the settings page (src/frontend/deploy-guard.jsx), rendered as Forge renders it, each resolver
// answered as src/deploy-guard.js answers it: the web trigger's address, its own secret made and shown once, fail open
// or closed, and a GitHub Actions step, a Bitbucket Pipelines step and a curl line to paste, none holding the secret.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answer, calls, openPage } from './ui-render.js';
import { DEMO_URL } from '../src/settings.js';

const SETTINGS = { url: DEMO_URL, config: null, auto: true, demo: true, nothingStandsOut: false, hasToken: false, gateSeen: null, gate: null };
const URL = 'https://8f2c1a9e-0000-4000-8000-000000000001.hello.atlassian-dev.net/x1/sherlog-deploy-guard-a1b2c3';
const SECRET = 'a-made-up-secret-for-the-deploy-guard-tests'; // never a real one
const MADE = Date.parse('2026-12-05T11:15:00Z');
const OPENS = { 'settings:get': SETTINGS, 'gate:projects': { projects: [] }, 'intake:get': { url: null, projectKey: null, secretAt: null } };
const [MAKE, ROTATE, CLOSED] = ["Make the deploy guard's secret", "Rotate the deploy guard's secret", 'Deploy guard: fail closed'];
const snippets = (page) => page.all('CodeBlock').filter((c) => c.props.text.includes('deploy-guard')).map((c) => [c.props.language, c.props.text]);

const GITHUB = ['- name: Ask Sherlog before deploying', '  uses: shaunmortal/sherlog-for-jira/.github/actions/sherlog-deploy-guard@main',
  '  with:', `    url: ${URL}`, '    secret: ${{ secrets.SHERLOG_GUARD_SECRET }}', '    service: checkout   # the service this job deploys'].join('\n');
const BITBUCKET = ['- step:', '    name: Ask Sherlog before deploying', '    script:', '      - |',
  `        status=$(printf 'Authorization: Bearer %s\\n' "$SHERLOG_GUARD_SECRET" | curl -sS -o sherlog.txt -w '%{http_code}' -H @- \\`,
  `          -H 'Content-Type: application/json' --data-binary "{\\"service\\": \\"checkout\\", \\"commit\\": \\"$BITBUCKET_COMMIT\\"}" \\`,
  `          ${URL})`, '        cat sherlog.txt; echo', '        test "$status" = 200'].join('\n');
const CURL = `printf 'Authorization: Bearer %s\\n' "$SHERLOG_GUARD_SECRET" | curl -sS --fail-with-body -H @- -H 'Content-Type: application/json' \\\n`
  + `  --data-binary '{"service": "checkout"}' ${URL}`;

test('a Jira admin sees what the guard holds, its address, fail open, and a GitHub Actions step, a Bitbucket step and a curl line to paste', async () => {
  answer({ ...OPENS, 'guard:get': { url: URL, secretAt: MADE, failsClosed: false } });
  const page = await openPage('settings');
  assert.match(page.text(), /^Deploy guard: before a deploy, GitHub Actions, Bitbucket Pipelines or any script asks Sherlog about the service it deploys\. While an open incident names that service as its root cause, and Sherlog's fix check has not cleared it nor has anyone signed off in the Sherlog panel, Sherlog answers 409 and the step fails, so the culprit is not deployed again before its fix is verified\. Otherwise it answers 200\.$/m);
  assert.match(page.text(), new RegExp(`^Deploy guard's address, to POST to:\\n${URL.replace(/[.]/g, '\\.')}$`, 'm'));
  assert.match(page.text(), /^Deploy guard's secret: made 2026-12-05 11:15 UTC\. Rotating makes a new one, and the old one stops working at once\.$/m);
  assert.ok(page.buttons().includes(ROTATE));
  assert.equal(page.isOn(CLOSED), false);
  assert.match(page.text(), /^Off unless you turn it on, and saved as you switch it\. When Sherlog cannot read its records or Jira, the guard then holds the deploy \(503\) instead of letting it through \(200, with words saying it could not check\)\.$/m);
  assert.deepEqual(snippets(page), [['yaml', GITHUB], ['yaml', BITBUCKET], ['bash', CURL]]);
  assert.match(page.text(), /^GitHub Actions: add this step before the deploy, with the secret in the repository's secrets as SHERLOG_GUARD_SECRET\. It sends the commit too, and fails the job on any answer but 200\.$/m);
  assert.match(page.text(), /^Bitbucket Pipelines: add this step before the deploy, with the secret as a secured repository variable, SHERLOG_GUARD_SECRET\.$/m);
  assert.match(page.text(), /^Anything else: this fails on any answer but 200\.$/m);
  assert.doesNotMatch(page.text(), /Copy the deploy guard's secret now/);
});

test('the secret is made with one click and shown once, in a warning; nothing to paste ever holds it', async () => {
  answer({ ...OPENS, 'guard:get': { url: URL, secretAt: null, failsClosed: false }, 'guard:secret': { secret: SECRET, secretAt: MADE } });
  const page = await openPage('settings');
  assert.match(page.text(), /^No deploy guard secret yet: the guard refuses everything until you make one\.$/m);
  await page.click(MAKE);
  assert.equal(calls.filter((c) => c.key === 'guard:secret').length, 1);
  const shown = page.messages().find((m) => m.title === "Copy the deploy guard's secret now: Sherlog shows it once");
  assert.equal(shown.appearance, 'warning');
  assert.equal(shown.text, `${SECRET}Keep it in your pipeline's secrets as SHERLOG_GUARD_SECRET. Callers send it as Authorization: Bearer and the secret.`);
  assert.ok(page.buttons().includes(ROTATE));
  assert.match(page.text(), /^Deploy guard's secret: made 2026-12-05 11:15 UTC\./m);
  assert.ok(snippets(page).every(([, text]) => !text.includes(SECRET)));
});

test('fail closed is saved as it is switched; a refusal or no answer is said, and the toggle stays as saved', async () => {
  const answers = [{ failsClosed: true }, { error: 'Only a Jira admin can set up the deploy guard.' }];
  answer({ ...OPENS, 'guard:get': { url: URL, secretAt: MADE, failsClosed: false }, 'guard:mode': () => answers.shift(),
    'guard:secret': () => { throw new Error('the resolver is gone'); } });
  const page = await openPage('settings');
  await page.toggle(CLOSED);
  assert.deepEqual(calls.filter((c) => c.key === 'guard:mode').map((c) => c.payload), [{ failsClosed: true }]);
  assert.equal(page.isOn(CLOSED), true);
  assert.deepEqual(page.messages().at(-1), { title: 'Saved', appearance: 'success', text: 'The deploy guard now fails closed.' });
  await page.toggle(CLOSED);
  assert.deepEqual(calls.filter((c) => c.key === 'guard:mode').map((c) => c.payload), [{ failsClosed: true }, { failsClosed: false }]);
  assert.equal(page.isOn(CLOSED), true, 'still as saved');
  assert.deepEqual(page.messages().at(-1), { title: 'Not saved', appearance: 'error', text: 'Only a Jira admin can set up the deploy guard.' });
  await page.click(ROTATE);
  assert.deepEqual(page.messages().at(-1), { title: 'Not saved', appearance: 'error', text: 'No answer from Sherlog. Try again.' });
  answer({ ...OPENS, 'guard:get': { url: URL, secretAt: MADE, failsClosed: true }, 'guard:mode': { failsClosed: false } });
  const closed = await openPage('settings');
  assert.equal(closed.isOn(CLOSED), true, 'as kept');
  await closed.toggle(CLOSED);
  assert.equal(closed.isOn(CLOSED), false);
  assert.deepEqual(closed.messages().at(-1), { title: 'Saved', appearance: 'success', text: 'The deploy guard now fails open.' });
});

test('an address Forge could not give, or a person who is not an admin, are said, with nothing to paste', async () => {
  answer({ ...OPENS, 'guard:get': { url: null, secretAt: MADE, failsClosed: false } });
  let page = await openPage('settings');
  assert.match(page.text(), /^Sherlog could not get the deploy guard's address from Forge just now\. Open this page again in a minute\.$/m);
  assert.deepEqual(snippets(page), []);
  answer({ ...OPENS, 'guard:get': { error: 'Only a Jira admin can set up the deploy guard.' } });
  page = await openPage('settings');
  assert.deepEqual(page.messages().find((m) => m.title === 'The deploy guard could not be read'),
    { title: 'The deploy guard could not be read', appearance: 'error', text: 'Only a Jira admin can set up the deploy guard.' });
  assert.deepEqual(snippets(page), []);
  answer(OPENS); // no answer at all
  page = await openPage('settings');
  assert.match(page.text(), /^Sherlog could not get the deploy guard's address from Forge just now/m);
});

test('settings that could not be read are said, with no button that would replace what is kept', async () => {
  const fails = () => { throw new Error('There was an error invoking the function'); };
  answer({ ...OPENS, 'intake:get': fails, 'guard:get': fails });
  let page = await openPage('settings');
  assert.doesNotMatch(page.text(), /No deploy guard secret yet|No secret yet/, 'unread is not "none made"');
  assert.deepEqual(page.buttons().filter((b) => /secret/i.test(b)), [], 'no click here can replace a secret in use');
  assert.deepEqual(page.messages().filter((m) => m.appearance === 'error').map((m) => [m.title, m.text]), [
    ['The alert intake could not be read', 'Open this page again in a minute. Nothing was changed.'],
    ['The deploy guard could not be read', 'Open this page again in a minute. Nothing was changed.']]);
  answer({ ...OPENS, 'settings:get': fails, 'guard:get': { url: URL, secretAt: MADE, failsClosed: true } });
  page = await openPage('settings');
  assert.deepEqual(page.buttons(), [], 'no form of defaults to save over what is kept');
  assert.deepEqual(page.messages(), [{ title: "Sherlog's settings could not be read", appearance: 'error', text: 'Open this page again in a minute. Nothing was changed.' }]);
  // a call that fails after the page opened is said, and the buttons work again
  answer({ ...OPENS, 'guard:get': { url: URL, secretAt: MADE, failsClosed: false }, 'settings:test': fails });
  page = await openPage('settings');
  await page.click('Test connection');
  assert.equal(page.messages().at(-1).title, 'The store could not be read');
  assert.ok(!page.isDisabled('Test connection'));
});

test('the Forge-only edition has the deploy guard too, last, after its alert intake', async () => {
  answer({ ...OPENS, 'settings:get': { ...SETTINGS, url: '', demo: false, noEgress: true }, 'intake:get': { url: URL, projectKey: 'OPS', secretAt: MADE },
    'guard:get': { url: URL, secretAt: MADE, failsClosed: false } });
  const words = (await openPage('settings')).text().split('\n');
  const guard = words.findIndex((l) => l.startsWith('Deploy guard: before a deploy'));
  assert.ok(guard > words.findIndex((l) => l.startsWith("This edition's way in. Alert intake:")), 'after the intake');
  assert.ok(guard > words.indexOf('Save'), 'after the settings form');
});
