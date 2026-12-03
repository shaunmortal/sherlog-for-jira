import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_URL, TEMPLATE, cleanSettings, isIncident } from '../src/settings.js';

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
