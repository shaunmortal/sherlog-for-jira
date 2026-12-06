// The incident record in the UI (src/frontend/record.jsx), rendered as Forge renders it, each resolver answered as
// src/record.js answers it: under a finished verdict, one line saying how many entries and that they are intact, or a
// warning naming the entry that fails; "Check the record" and "Export the record"; and on the settings page, this
// site's public key and its fingerprint. The key is made here, at random: none is written in this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { DONE, PANEL_OPENS, answer, calls, openPage } from './ui-render.js';
import { fingerprintOf } from '../src/record-chain.js';
import { DEMO_URL } from '../src/settings.js';

const PUBLIC = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const FINGERPRINT = fingerprintOf(PUBLIC);
const HEAD = 'a'.repeat(64);
const INTACT = { ok: true, count: 4, head: HEAD, fingerprint: FINGERPRINT, words: `Record intact: 4 entries, signed by this site's key ${FINGERPRINT}.` };
const BROKEN = { ok: false, count: 4, entry: 2, why: 'its signature does not verify with this key: it was changed after it was signed', fingerprint: FINGERPRINT,
  words: 'Record not intact: entry 2 of 4 fails: its signature does not verify with this key: it was changed after it was signed.' };
const AROUND = { spaces: { spaces: [] }, 'signoff:get': { signoff: null } };
const [CHECK, EXPORT] = ['Check the record', 'Export the record'];

/** The panel on a finished verdict, `record:check` answered with `check`, and the rest as given. */
async function panelWith(check, more = {}) {
  answer({ ...PANEL_OPENS, ...AROUND, get: DONE, 'record:check': check, ...more });
  return openPage('panel');
}

test('under a finished verdict, one small line says how many entries the record holds and that they are intact', async () => {
  const panel = await panelWith(INTACT);
  const words = panel.text().split('\n');
  assert.equal(words[words.indexOf(CHECK) - 1], 'Record: 4 entries, intact');
  assert.deepEqual(panel.rowOf(CHECK), [[CHECK, 'subtle'], [EXPORT, 'subtle']]);
  assert.ok(panel.wraps(CHECK), 'the two buttons wrap at 320 px');
  assert.ok(!panel.primaries().includes(CHECK), "the loop's next step stays the one primary button");
  const one = await panelWith({ ...INTACT, count: 1, words: `Record intact: 1 entry, signed by this site's key ${FINGERPRINT}.` });
  assert.match(one.text(), /^Record: 1 entry, intact$/m);
});

test('Check the record asks again and says the whole answer: how many entries and the key that signed them', async () => {
  const answers = [INTACT, { ...INTACT, count: 5, words: `Record intact: 5 entries, signed by this site's key ${FINGERPRINT}.` }];
  const panel = await panelWith(() => answers.shift());
  await panel.click(CHECK);
  assert.deepEqual(calls.filter((c) => c.key === 'record:check').length, 2);
  assert.match(panel.text(), new RegExp(`^Record intact: 5 entries, signed by this site's key ${FINGERPRINT}\\.$`, 'm'));
  assert.match(panel.text(), /^Record: 5 entries, intact$/m, 'the line follows the new answer');
});

test("a record that is not intact is a warning naming the entry that fails and why, and checking again can't hide it", async () => {
  const panel = await panelWith(BROKEN);
  const record = () => panel.messages().filter((m) => m.title === 'Record not intact').map((m) => [m.appearance, m.text]);
  assert.deepEqual(record(), [['warning', BROKEN.words]]);
  assert.doesNotMatch(panel.text(), /entries, intact/);
  await panel.click(CHECK);
  assert.deepEqual(record(), [['warning', BROKEN.words]]);
});

test('Export the record attaches it to the incident and says how to check it outside Jira; a refusal is said as it is', async () => {
  const exports = [{ attached: 'sherlog-record-OPS-12-20261206T093000Z.json', words: INTACT.words },
    { error: 'Jira refused the file: attaching it needs the Create attachments permission on OPS-12.' }];
  const panel = await panelWith(INTACT, { 'record:export': () => exports.shift() });
  await panel.click(EXPORT);
  assert.deepEqual(calls.at(-1), { key: 'record:export', payload: undefined });
  assert.match(panel.text(), /^Attached to this incident as sherlog-record-OPS-12-20261206T093000Z\.json\. Anyone can check it outside Jira with scripts\/verify-record\.mjs and the public key in Sherlog settings\.$/m);
  await panel.click(EXPORT);
  assert.match(panel.text(), /^Jira refused the file: attaching it needs the Create attachments permission on OPS-12\.$/m);
});

test('no entry yet, or no answer at all, shows nothing; a record Sherlog cannot read says so, and an unanswered click says to try again', async () => {
  for (const check of [{ ok: true, count: 0, words: 'No record yet: nothing decisive has happened on this incident.' }, null]) {
    const panel = await panelWith(check);
    assert.ok(!panel.buttons().includes(CHECK));
    assert.doesNotMatch(panel.text(), /^Record/m);
  }
  answer({ ...PANEL_OPENS, ...AROUND, get: DONE }); // record:check unanswered: the bridge fails
  assert.ok(!(await openPage('panel')).buttons().includes(CHECK));
  const panel = await panelWith({ error: 'Sherlog could not read the record just now. Try again in a minute.' }, {
    'record:export': () => { throw new Error('the bridge failed'); } });
  assert.match(panel.text(), /^Record: Sherlog could not read it just now\.$/m);
  await panel.click(EXPORT);
  assert.match(panel.text(), /^No answer from Sherlog\. Try again in a minute\.$/m);
  assert.equal(panel.isDisabled(CHECK), false, 'the buttons come back once Sherlog answers');
});

// --- settings ----------------------------------------------------------------------------------------------------

const SETTINGS = { url: DEMO_URL, config: null, auto: true, demo: true, nothingStandsOut: false, hasToken: false, gateSeen: null, gate: null };
const OPENS = { 'settings:get': SETTINGS, 'gate:projects': { projects: [] }, 'intake:get': { url: null, projectKey: null, secretAt: null },
  'guard:get': { url: null, secretAt: null, failsClosed: false } };

test("settings show what the record is, and this site's public key with its fingerprint, to check an export with", async () => {
  answer({ ...OPENS, 'record:key': { publicKey: PUBLIC, fingerprint: FINGERPRINT } });
  const page = await openPage('settings');
  assert.match(page.text(), /^The incident record: Sherlog writes every decisive step on an incident \(the investigation, its verdict, the rollback request, the fix check, a sign-off without it, the resolve gate and the deploy guard deciding\) to a record in this app's storage, each entry linked to the one before by its SHA-256 and signed with this site's Ed25519 key\./m);
  assert.match(page.text(), new RegExp(`^This site's public key \\(Ed25519, base64\\), fingerprint ${FINGERPRINT}:$`, 'm'));
  assert.deepEqual(page.all('CodeBlock').filter((c) => c.props.text === PUBLIC).map((c) => c.props.language), ['text']);
  assert.match(page.text(), /^It proves an entry was not changed after it was signed by anyone without this site's key\. It does not prove what Sherlog read from your monitoring was true\.$/m);
});

test('settings that cannot read the key say so, and show no key', async () => {
  answer({ ...OPENS, 'record:key': { error: "Sherlog could not read this site's signing key just now. Try again in a minute." } });
  let page = await openPage('settings');
  assert.match(page.text(), /^Sherlog could not read this site's signing key just now\. Try again in a minute\.$/m);
  assert.doesNotMatch(page.text(), /public key \(Ed25519/);
  answer(OPENS); // unanswered: the bridge fails
  page = await openPage('settings');
  assert.match(page.text(), /^No answer from Sherlog\. Try again in a minute\.$/m);
});
