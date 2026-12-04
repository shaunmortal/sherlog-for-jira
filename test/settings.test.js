import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_URL, TEMPLATE, authHeader, cleanSettings, isIncident, windowEnd } from '../src/settings.js';

test("Sherlog's demo store needs no queries, and is said to be the demo", () => {
  assert.deepEqual(cleanSettings({ url: `${DEMO_URL}/`, auto: true }), { url: DEMO_URL, config: null, auto: true, demo: true });
});

test("a team's store needs https and a query for every metric; JSON text is accepted", () => {
  const settings = cleanSettings({ url: ' https://prom.example.com ', config: JSON.stringify(TEMPLATE), auto: false });
  assert.equal(settings.url, 'https://prom.example.com');
  assert.equal(settings.demo, false);
  assert.equal(settings.auto, false);
  assert.deepEqual(Object.keys(settings.config.queries).sort(), ['cpu_pct', 'error_rate', 'latency_ms', 'memory_mb']);
  assert.throws(() => cleanSettings({ url: 'http://prom.example.com', config: TEMPLATE }), /https/);
  assert.throws(() => cleanSettings({ url: 'https://prom.example.com', config: '{not json' }), /JSON/);
  assert.throws(() => cleanSettings({ url: 'https://prom.example.com', config: { queries: { latency_ms: 'x' } } }), /cpu_pct/);
  assert.throws(() => cleanSettings({ url: '' }), /URL/);
});

test('automatic runs are on unless turned off', () => {
  assert.equal(cleanSettings({ url: DEMO_URL }).auto, true);
});

test('an incident is an Incident work type or anything labelled incident', () => {
  assert.equal(isIncident({ issuetype: { name: '[System] Incident' } }), true);
  assert.equal(isIncident({ issuetype: { name: 'Bug' }, labels: ['Incident'] }), true);
  assert.equal(isIncident({ issuetype: { name: 'Story' }, labels: ['ui'] }), false);
  assert.equal(isIncident(undefined), false);
});

test('the window read for an incident that started a while ago keeps 5 healthy minutes before it', () => {
  const now = 1_800_000_000;
  assert.equal(windowEnd(0, now), undefined); // just now: the 10 minutes before now
  assert.equal(windowEnd(30, now), now - 25 * 60); // started 30 minutes ago: 5 minutes before it, 5 after
  assert.equal(windowEnd(3, now), undefined);
});

test("the starting template's error rate is 0, not missing, for a service that never answered a 5xx", () => {
  assert.match(TEMPLATE.queries.error_rate, /\bor\b.*\* 0/);
});

test('a store token is sent as a bearer token, and user:password (Grafana Cloud) as Basic auth', () => {
  assert.deepEqual(authHeader(undefined), {});
  assert.deepEqual(authHeader('abc.def'), { Authorization: 'Bearer abc.def' });
  assert.deepEqual(authHeader('123456:glc_secret'), { Authorization: `Basic ${Buffer.from('123456:glc_secret').toString('base64')}` });
});
