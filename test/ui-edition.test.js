// The Forge-only edition's pages (editions/forge-only), rendered as Forge renders them, each resolver answered as that
// edition's server answers it (test/edition.test.js checks those answers): the panel's demos are the sample alone,
// and the settings page keeps no store but the demo store, refusing any other before anything is sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PANEL_OPENS, answer, bridged, calls, openPage } from './ui-render.js';
import { DEMO_URL } from '../src/settings.js';
import { NO_STORE } from '../src/edition.js';

const TRY_DEMO = 'Try Sherlog on a demo';
const SAMPLE = 'Investigate a sample outage';
// what the edition's server answers: 'meta' asks no lab, and a fresh site has no store
const META = { labOn: false, noEgress: true, services: [], faults: [] };
const SOURCE = { connected: false, demo: false, auto: true, noEgress: true };
const SETTINGS = { url: '', config: null, auto: true, demo: false, nothingStandsOut: false, hasToken: false,
  gateFailsClosed: false, gateSeparateDuties: false, gateSeen: null, noEgress: true };

test("the edition's demos are the sample alone: no lab, no drill, no Moriarty, and nothing said about a lab", async () => {
  answer({ ...PANEL_OPENS, 'source:status': SOURCE, meta: META, start: { refused: 'stop here' } });
  const panel = await openPage('panel');
  await panel.click(TRY_DEMO);
  assert.ok(panel.headings().includes('Try Sherlog on a demo'));
  assert.ok(panel.buttons().includes(SAMPLE));
  for (const gone of ['Break it for real', 'Summon Moriarty']) assert.ok(!panel.buttons().includes(gone), gone);
  assert.deepEqual(panel.all('Select').map((s) => s.props.inputId), []);
  assert.doesNotMatch(panel.text(), /eight-service|lab/);
  await panel.click(SAMPLE);
  assert.deepEqual(calls.find((c) => c.key === 'start').payload, { kind: 'sample' });
});

test('with no store, the panel says incidents arrive as files, and where the demo store is turned on', async () => {
  answer({ ...PANEL_OPENS, 'source:status': SOURCE });
  const panel = await openPage('panel');
  assert.match(panel.text(), new RegExp(`^${NO_STORE.replace(/[.()]/g, '\\$&')} A Jira admin can turn on Sherlog's demo store in Jira settings, Apps, Sherlog settings\\.$`, 'm'));
  assert.doesNotMatch(panel.text(), /adds your Prometheus/);
});

test("the edition's settings page says how incidents get in, and has no store's fields, token or approval to give", async () => {
  answer({ 'settings:get': SETTINGS });
  const page = await openPage('settings');
  assert.match(page.text(), /^This edition reads no store over the internet: send incidents to its alert intake \(Sherlog settings\) from Alertmanager or scripts\/push-incident\.mjs\. Each sherlog-incident\/1 file it is sent, or that is attached, is investigated by itself, inside Atlassian, on Atlassian-hosted Claude, and its fix is checked from the file of the 10 minutes after the rollback\.$/m);
  for (const gone of ['Token (optional)', 'What sends metrics to your store', 'Service label', 'Queries', 'Loki URL (optional)',
    'Where your metrics are', 'Datadog site', 'Datadog API key', 'Datadog application key']) {
    assert.ok(!page.texts('Label').includes(gone), gone);
  }
  assert.ok(!page.buttons().includes('Find who calls whom'));
  assert.doesNotMatch(page.text(), /Prometheus-compatible|approve it in Atlassian's dialog|Datadog/);
  assert.ok(page.messages().some((m) => m.title === 'Try it without a file'));
});

const STORE = 'https://prometheus.example.com';

test("a store's URL is refused beside the field, with what to do instead, and nothing is sent or approved", async () => {
  answer({ 'settings:get': SETTINGS });
  const page = await openPage('settings');
  await page.type('Store URL', STORE);
  for (const button of ['Test connection', 'Save']) {
    await page.click(button);
    assert.deepEqual(page.texts('ErrorMessage'), [NO_STORE]);
  }
  assert.deepEqual(calls.map((c) => c.key), ['settings:get', 'intake:get', 'gate:projects', 'guard:get', 'record:key']);
  assert.deepEqual(bridged.filter((cmd) => cmd.startsWith('__permission__')), []);
  // the full edition, for contrast: the same URL asks Atlassian's dialog, then tests the store
  answer({ 'settings:get': { ...SETTINGS, noEgress: undefined }, 'settings:test': { services: ['cart'], alarm: false } });
  const full = await openPage('settings');
  await full.type('Store URL', STORE);
  await full.click('Test connection');
  assert.deepEqual(bridged.filter((cmd) => cmd.startsWith('__permission__')), ['__permission__egressGet', '__permission__egressSet']);
  assert.equal(calls.find((c) => c.key === 'settings:test').payload.url, STORE);
});

test('the demo store is chosen, tested and saved with the other settings, from the app itself', async () => {
  answer({ 'settings:get': SETTINGS, 'settings:test': { services: ['cart', 'checkout'], alarm: false },
    'settings:save': { saved: true, demo: true } });
  const page = await openPage('settings');
  await page.click('Use the demo store');
  await page.toggle('Resolve gate: fail closed');
  await page.click('Test connection');
  assert.deepEqual(page.messages().at(-1), { title: 'Connected: 2 services', appearance: 'success', text: 'No alarm in the last 10 minutes: all quiet.' });
  await page.click('Save');
  const saved = calls.find((c) => c.key === 'settings:save').payload;
  assert.deepEqual([saved.url, saved.config, saved.gateFailsClosed], [DEMO_URL, null, true]);
  assert.deepEqual(page.texts('ErrorMessage'), []);
});
