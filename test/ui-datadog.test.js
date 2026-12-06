// The settings page with Datadog as the source (src/frontend/settings.jsx and datadog.jsx), rendered as Forge renders
// it, each resolver answered as src/settings-page.js answers it: Datadog's fields in place of the store's, its keys typed
// and never shown, each field's problem beside it before anything is sent, Datadog's API approved under its own egress
// key, and what Test connection found, by service and by query.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answer, bridged, calls, egressRefused, egressSet, openPage } from './ui-render.js';
import { DATADOG_KEY_WORDS, DATADOG_QUERIES, DATADOG_SITES, DATADOG_VERSIONS, DEMO_URL } from '../src/settings.js';

const FRESH = { url: '', config: null, auto: true, demo: false, nothingStandsOut: false, hasToken: false, gateSeen: null };
const SOURCE = 'Where your metrics are';
const [SITE, API_FIELD, APP_FIELD, TAG, VERSIONS, CALLS] = ['Datadog site', 'Datadog API key', 'Datadog application key', 'Service tag',
  'Versions query (optional)', 'Which service calls which (optional)'];
const QUERY_LABELS = ['Latency query (milliseconds)', 'Error rate query (0 to 1)', 'CPU query (per cent of one core)', 'Memory query (MB)'];
const STORE_LABELS = ['Store URL', 'Token (optional)', 'What sends metrics to your store', 'Loki URL (optional)'];
const field = (page, id) => [...page.all('Textfield'), ...page.all('TextArea')].find((f) => f.props.id.endsWith(`-${id}`)); // Forge prefixes ids
const approved = () => egressSet.flatMap((s) => s.egresses.map((e) => [e.key, e.configured.map((c) => c.domain)]));
const FOUND = { latency_ms: ['cart', 'checkout'], error_rate: ['cart', 'checkout'], cpu_pct: ['cart', 'checkout', 'redis'], memory_mb: ['cart', 'checkout', 'redis'] };

/** The settings page of a fresh site, Datadog picked as the source. */
async function datadogPage(answers = {}) {
  answer({ 'settings:get': FRESH, ...answers });
  const page = await openPage('settings');
  await page.choose(SOURCE, 'datadog');
  return page;
}

test("picking Datadog shows its fields in place of the store's, filled with the defaults a typical APM and Agent setup reads", async () => {
  answer({ 'settings:get': FRESH });
  const page = await openPage('settings');
  assert.deepEqual(page.options(SOURCE), ['A Prometheus-compatible store', 'Datadog']);
  assert.ok(page.texts('Label').includes('Store URL') && !page.texts('Label').includes(SITE));
  await page.choose(SOURCE, 'datadog');
  const labels = page.texts('Label');
  for (const shown of [SITE, API_FIELD, APP_FIELD, TAG, ...QUERY_LABELS, VERSIONS, CALLS]) assert.ok(labels.includes(shown), shown);
  for (const gone of STORE_LABELS) assert.ok(!labels.includes(gone), gone);
  assert.ok(!page.buttons().includes('Find who calls whom'));
  assert.deepEqual(page.options(SITE), DATADOG_SITES);
  assert.equal(page.all('Select').find((s) => s.props.inputId.endsWith('sherlog-dd-site')).props.value.value, 'datadoghq.com');
  assert.deepEqual(['latency', 'errors', 'cpu', 'memory'].map((id) => field(page, `sherlog-dd-${id}`).props.defaultValue), Object.values(DATADOG_QUERIES));
  assert.deepEqual([field(page, 'sherlog-dd-tag').props.defaultValue, field(page, 'sherlog-dd-versions').props.defaultValue,
    field(page, 'sherlog-dd-calls').props.defaultValue], ['service', DATADOG_VERSIONS, '']);
  for (const key of ['sherlog-dd-api-key', 'sherlog-dd-app-key']) assert.equal(field(page, key).props.type, 'password');
  assert.match(page.text(), /^The application key needs only the timeseries_query scope\. Both keys are kept as Forge secrets, sent only to Datadog, and never shown on this page again\.$/m);
  assert.match(page.text(), /^Datadog metric queries, each returning one series per service: \$service is replaced by the service tag/m);
  // back to a store: its fields again
  await page.choose(SOURCE, 'store');
  assert.ok(page.texts('Label').includes('Store URL') && !page.texts('Label').includes(SITE));
});

test("Test connection approves Datadog's API on its own key, sends the site, queries and keys typed, and says what each query found", async () => {
  const page = await datadogPage({ 'settings:test': { services: ['cart', 'checkout', 'redis'], alarm: false, abnormal: [], found: FOUND } });
  await page.choose(SITE, 'datadoghq.eu');
  await page.type(API_FIELD, 'typed-api');
  await page.type(APP_FIELD, 'typed-app');
  await page.type(TAG, 'app');
  await page.type(CALLS, '{"cart": ["redis"], "checkout": ["cart"], "redis": []}');
  await page.click('Test connection');
  assert.deepEqual(page.texts('ErrorMessage'), []);
  assert.deepEqual(approved(), [['datadog', ['https://api.datadoghq.eu']]]);
  const sent = calls.find((c) => c.key === 'settings:test').payload;
  assert.deepEqual(sent, { source: 'datadog', datadog: { site: 'datadoghq.eu', tag: 'app', queries: DATADOG_QUERIES, versions: DATADOG_VERSIONS,
    calls: '{"cart": ["redis"], "checkout": ["cart"], "redis": []}' }, datadogApiKey: 'typed-api', datadogAppKey: 'typed-app',
  auto: true, nothingStandsOut: false, gateFailsClosed: false, gateSeparateDuties: false });
  assert.deepEqual(page.messages().at(-1), { title: 'Connected: 3 services', appearance: 'success', text: 'No alarm in the last 10 minutes: all quiet. '
    + 'Services by their tag: cart, checkout, redis. Services each query found: latency 2, error rate 2, CPU 3, memory 3.' });
});

test('a query that found no service is a warning naming it; a Datadog that could not be read says why, beside what each query found', async () => {
  const none = { ...FOUND, error_rate: [], memory_mb: [] };
  let page = await datadogPage({ 'settings:get': { ...FRESH, hasDatadogApiKey: true, hasDatadogAppKey: true },
    'settings:test': { services: ['cart', 'checkout'], alarm: true, abnormal: ['checkout'], found: none } });
  await page.click('Test connection');
  assert.deepEqual(page.messages().at(-1), { title: 'Connected: 2 services', appearance: 'warning', text: 'An alarm is firing now. Most abnormal: checkout. '
    + 'Services by their tag: cart, checkout, redis. Services each query found: latency 2, error rate 0, CPU 3, memory 0. Check the error rate and memory queries: they found no service.' });
  page = await datadogPage({ 'settings:get': { ...FRESH, hasDatadogApiKey: true, hasDatadogAppKey: true },
    'settings:test': { error: 'cart latency_ms has no samples from 10:00:00 UTC to 10:01:00 UTC (60 s).', found: { ...none, cpu_pct: [] } } });
  await page.click('Test connection');
  assert.deepEqual(page.messages().at(-1), { title: 'Datadog could not be read', appearance: 'error', text: 'cart latency_ms has no samples from 10:00:00 UTC '
    + 'to 10:01:00 UTC (60 s). Services by their tag: cart, checkout. Services each query found: latency 2, error rate 0, CPU 0, memory 0. '
    + 'Check the error rate, CPU and memory queries: they found no service.' });
  const many = Object.fromEntries(Object.keys(FOUND).map((m) => [m, Array.from({ length: 12 }, (_, i) => `s${String(i).padStart(2, '0')}`)]));
  page = await datadogPage({ 'settings:get': { ...FRESH, hasDatadogApiKey: true, hasDatadogAppKey: true },
    'settings:test': { error: 'Datadog answered 403: check the keys.', found: many } });
  await page.click('Test connection');
  assert.match(page.messages().at(-1).text, /^Datadog answered 403: check the keys\. Services by their tag: s00, s01, .*, s09 and 2 more\. Services each query found: latency 12,/);
  page = await datadogPage({ 'settings:get': { ...FRESH, hasDatadogApiKey: true, hasDatadogAppKey: true }, 'settings:test': {} });
  await page.click('Test connection');
  assert.deepEqual(page.messages().at(-1), { title: 'Datadog could not be read', appearance: 'error', text: 'No answer from Datadog.' });
  page = await datadogPage({ 'settings:get': { ...FRESH, hasDatadogApiKey: true, hasDatadogAppKey: true },
    'settings:test': { services: ['cart'], alarm: false, abnormal: [], found: { ...FOUND, cpu_pct: [] } } });
  await page.click('Test connection');
  assert.match(page.messages().at(-1).text, / Check the CPU query: it found no service\.$/);
});

test('each Datadog field that cannot work is shown beside it, a key neither typed nor kept among them, and nothing is sent or approved', async () => {
  const page = await datadogPage();
  await page.type(TAG, 'svc:name');
  await page.type(QUERY_LABELS[0], 'avg:trace.http.request{*}');
  await page.type(CALLS, '{"cart": ["cart"], "redis": []}');
  await page.click('Save');
  assert.deepEqual(page.texts('ErrorMessage'), [DATADOG_KEY_WORDS.datadogApiKey, DATADOG_KEY_WORDS.datadogAppKey,
    'Give the tag that names each service, such as service: a letter, then letters, digits, underscores, minuses, periods or slashes.',
    'Give the Datadog query for latency, with $service where the service tag goes, such as ... by {$service}.',
    'Which service calls which: cart calls itself.']);
  assert.ok(field(page, 'sherlog-dd-api-key').props.isInvalid);
  await page.click('Test connection');
  assert.deepEqual([calls.map((c) => c.key).filter((k) => k.startsWith('settings:')), bridged.filter((b) => b.startsWith('__permission__'))], [['settings:get'], []]);
});

test("Datadog as saved opens filled in, its keys said to be saved and never shown; Save sends a key only when one is typed", async () => {
  const saved = { ...FRESH, url: 'https://api.us5.datadoghq.com', source: 'datadog', hasDatadogApiKey: true, hasDatadogAppKey: true,
    datadog: { site: 'us5.datadoghq.com', tag: 'app', queries: { ...DATADOG_QUERIES, latency_ms: 'p95:trace.servlet.request{env:prod} by {$service} * 1000' },
      calls: { cart: [], web: ['cart'] } } };
  answer({ 'settings:get': saved, 'settings:save': { saved: true, demo: false } });
  const page = await openPage('settings');
  assert.equal(page.all('Select').find((s) => s.props.inputId.endsWith('sherlog-source')).props.value.value, 'datadog');
  assert.ok(!page.texts('Label').includes('Store URL'));
  assert.equal(field(page, 'sherlog-dd-latency').props.defaultValue, 'p95:trace.servlet.request{env:prod} by {$service} * 1000');
  assert.deepEqual([field(page, 'sherlog-dd-tag').props.defaultValue, field(page, 'sherlog-dd-versions').props.defaultValue], ['app', '']);
  assert.equal(field(page, 'sherlog-dd-calls').props.defaultValue, '{\n  "cart": [],\n  "web": [\n    "cart"\n  ]\n}');
  for (const key of ['sherlog-dd-api-key', 'sherlog-dd-app-key']) {
    assert.deepEqual([field(page, key).props.defaultValue, field(page, key).props.placeholder], ['', 'A key is saved; type a new one to replace it']);
  }
  await page.type(APP_FIELD, 'a-new-app-key');
  await page.click('Save');
  const sent = calls.find((c) => c.key === 'settings:save').payload;
  assert.deepEqual([sent.datadogApiKey, sent.datadogAppKey, sent.datadog.site, sent.url], [undefined, 'a-new-app-key', 'us5.datadoghq.com', undefined]);
  assert.deepEqual(approved(), [['datadog', ['https://api.us5.datadoghq.com']]]);
  assert.equal(field(page, 'sherlog-dd-app-key').props.defaultValue, ''); // the key typed is not kept on the page
  assert.deepEqual(page.messages().at(-1).title, 'Saved');
});

test('a fresh Datadog saved with its keys says they are saved after; a refused approval stops it before anything is sent', async () => {
  let page = await datadogPage({ 'settings:save': { saved: true, demo: false } });
  await page.type(API_FIELD, 'k1');
  await page.type(APP_FIELD, 'k2');
  await page.click('Save');
  assert.equal(field(page, 'sherlog-dd-api-key').props.placeholder, 'A key is saved; type a new one to replace it');
  page = await datadogPage({ 'settings:get': { ...FRESH, hasDatadogApiKey: true, hasDatadogAppKey: true } });
  egressRefused.add('datadog');
  await page.click('Test connection');
  assert.deepEqual(page.messages().at(-1), { title: 'Sherlog may not reach Datadog', appearance: 'error',
    text: 'Atlassian did not allow the connection (The admin cancelled the dialog). Only a Jira admin can approve it.' });
  assert.ok(!calls.some((c) => c.key === 'settings:test'));
});

test("the demo store's button goes back to a store, the demo's", async () => {
  const page = await datadogPage({ 'settings:save': { saved: true, demo: true } });
  await page.click('Use the demo store');
  assert.ok(page.texts('Label').includes('Store URL') && !page.texts('Label').includes(SITE));
  await page.click('Save');
  assert.equal(calls.find((c) => c.key === 'settings:save').payload.url, DEMO_URL);
  assert.equal(calls.find((c) => c.key === 'settings:save').payload.source, undefined);
});
