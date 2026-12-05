// Alertmanager's webhook as the alert intake (src/intake.js) and scripts/push-incident.mjs --serve read it
// (src/alerts.js): what is refused, the firing alerts in order, and the incident's title, description and work type.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_NOTE_CHARS, MAX_SUMMARY_CHARS, adf, alertText, clipped, firingOf, incidentType, utc } from '../src/alerts.js';

const alert = (more = {}) => ({ status: 'firing', labels: { alertname: 'HighLatency', service: 'db' }, annotations: {},
  startsAt: '2026-12-05T09:30:00Z', ...more });
const payload = (alerts, more = {}) => ({ version: '4', groupKey: '{}:{alertname="HighLatency"}', alerts, ...more });
const refusal = (fn) => { try { fn(); } catch (err) { return [err.status, err.message]; } return null; };
const NOT_ALERTMANAGER = [400, 'expected an Alertmanager webhook payload (version "4", or "1" from Grafana alerting, with groupKey and alerts)'];

test("anything but Alertmanager's version 4 is refused as a bad request, with what was expected", () => {
  for (const bad of [null, [], 'x', payload([], { version: 4 }), payload([], { version: '3' }), payload('alerts'), payload([], { groupKey: 7 }),
    payload([], { groupKey: '' }), payload([], { groupKey: 'g'.repeat(2001) })]) {
    assert.deepEqual(refusal(() => firingOf(bad)), NOT_ALERTMANAGER, JSON.stringify(bad)?.slice(0, 60));
  }
  assert.deepEqual(firingOf(payload([], { groupKey: 'g'.repeat(2000) })), [], 'a group key of 2,000 characters is read');
  // Grafana alerting's webhook contact point sends the same fields, as its version 1
  assert.deepEqual(firingOf(payload([alert()], { version: '1' })).map((a) => a.labels.alertname), ['HighLatency']);
  const EACH = [400, 'each alert must be "firing" or "resolved", with its labels'];
  for (const bad of [null, 'firing', alert({ status: 'pending' }), alert({ status: undefined }), alert({ labels: null }), alert({ labels: [] }),
    alert({ labels: 'x' })]) {
    assert.deepEqual(refusal(() => firingOf(payload([alert(), bad]))), EACH, JSON.stringify(bad));
  }
  assert.deepEqual(refusal(() => firingOf(payload([alert({ startsAt: 'soon' })]))), [400, 'a firing alert has no readable startsAt']);
  assert.deepEqual(firingOf(payload([alert({ status: 'resolved', startsAt: 'soon' })])), [], 'a resolved alert needs no start');
});

test('the firing alerts come earliest first, each with its start in unix seconds; resolved ones are left out', () => {
  const firing = firingOf(payload([alert({ labels: { alertname: 'B' }, startsAt: '2026-12-05T09:31:00Z' }),
    alert({ status: 'resolved', labels: { alertname: 'C' } }), alert({ labels: { alertname: 'A' }, startsAt: '2026-12-05T09:30:30.5Z' })]));
  assert.deepEqual(firing.map((a) => [a.labels.alertname, a.at]), [['A', 1_796_463_030.5], ['B', 1_796_463_060]]);
  assert.equal(firing[0].status, 'firing', 'the alert as sent, with its start beside it');
});

test("the incident's title and description come from the earliest alert, then the group, as Alertmanager words them", () => {
  const at = Date.parse('2026-12-05T09:30:00Z') / 1000;
  const full = alertText(payload([], { externalURL: 'http://alertmanager:9093', groupLabels: { alertname: 'HighLatency', cluster: 'eu' } }),
    { ...alert({ annotations: { summary: 'db p99 above 200 ms', description: ' db has been slow\n for 2 minutes. ' } }), at });
  assert.deepEqual(full, { summary: 'HighLatency: db p99 above 200 ms', lines: ['HighLatency firing since 2026-12-05 09:30:00 UTC (Alertmanager http://alertmanager:9093).',
    'db has been slow for 2 minutes.', 'Labels: alertname=HighLatency, service=db'] });
  // no summary of its own: the group's common one, else the group's labels but its name; no name: "Alert"
  const common = alertText(payload([], { commonAnnotations: { summary: 'all of eu is slow' } }), { ...alert(), at });
  assert.equal(common.summary, 'HighLatency: all of eu is slow');
  const scoped = alertText(payload([], { groupLabels: { alertname: 'X', cluster: 'eu', team: 'db' } }), { ...alert({ labels: {} }), at });
  assert.deepEqual(scoped, { summary: 'Alert: cluster=eu, team=db', lines: ['Alert firing since 2026-12-05 09:30:00 UTC (Alertmanager).', undefined, ''] });
  assert.equal(alertText(payload([], { groupLabels: ['x'], externalURL: 7 }), { ...alert(), at }).summary, 'HighLatency');
  // an alert with no annotations at all, as Grafana can send one
  const bare = alertText(payload([], { commonAnnotations: { summary: 'eu is slow' } }), { ...alert({ annotations: undefined }), at });
  assert.deepEqual([bare.summary, bare.lines[1]], ['HighLatency: eu is slow', undefined]);
  // cut to Jira's 255 characters, and each note to 1,000
  const long = alertText(payload([]), { ...alert({ annotations: { summary: 's'.repeat(300), description: 'd'.repeat(1200) } }), at });
  assert.equal(long.summary.length, MAX_SUMMARY_CHARS);
  assert.ok(long.summary.endsWith('s…'));
  assert.equal(long.lines[1].length, MAX_NOTE_CHARS);
});

test('a line is cut with an ellipsis only past its limit, and a time reads in UTC to the second', () => {
  assert.equal(clipped('  a \n b  ', 5), 'a b');
  assert.equal(clipped('abcde', 5), 'abcde');
  assert.equal(clipped('abcdef', 5), 'abcd…');
  assert.equal(clipped(42, 5), '42');
  assert.equal(utc(0), '1970-01-01 00:00:00 UTC');
  assert.equal(utc(1_796_463_030.9), '2026-12-05 09:30:30 UTC');
});

test('the work type: an Incident, else a Task labelled incident, never a sub-task, and no demo label', () => {
  const types = [{ id: '1', name: 'Incident sub-task', subtask: true }, { id: '2', name: 'Task' }, { id: '3', name: 'Major Incident' }];
  assert.deepEqual(incidentType(types, false), { type: types[2], labels: [] });
  assert.deepEqual(incidentType(types, true), { type: types[1], labels: ['incident'] });
  assert.equal(incidentType([{ id: '1', name: 'Sub-task', subtask: true }], false), null);
  assert.equal(incidentType(undefined, false), null);
});

test('a description is a paragraph per line, empty lines left out', () => {
  assert.deepEqual(adf(['one', '', undefined, 'two']), { type: 'doc', version: 1, content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'one' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'two' }] }] });
});
