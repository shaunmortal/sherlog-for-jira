// A new incident's start: the store's own earliest firing alert, else its creation time with the onset guard, and
// the guard itself in the engine (sim.py's ONSET_GUARD): a fault that began before the stated start is still found.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { earliestAlert, fromCreation, onsetLine, onsetOf, LOOK_BACK_SECONDS, ONSET_GUARD_TICKS } from '../src/onset.js';
import { readDoc, BASELINE_TICKS, WINDOW_TICKS } from '../src/engine/incident.js';
import { runTool } from '../src/engine/tools.js';

const CREATED = Date.parse('2026-12-05T14:10:00Z') / 1000;
const alert = (alertname, activeAt, state = 'firing', labels = {}) => ({ labels: { alertname, ...labels }, annotations: {}, state, activeAt, value: '1e+00' });
const answer = (alerts) => ({ status: 'success', data: { alerts } });

test('the earliest firing alert within the look-back is the start; pending, always-firing, old and unreadable ones are not', () => {
  const alerts = [
    alert('HighLatency', '2026-12-05T14:02:00.60602144Z'),
    alert('Errors', '2026-12-05T14:05:00+00:00'),
    alert('StillPending', '2026-12-05T13:50:00Z', 'pending'),
    alert('Watchdog', '2026-12-05T13:00:00Z', 'firing', { severity: 'none' }),
    alert('CPUThrottlingHigh', '2026-12-05T12:35:00Z', 'firing', { severity: 'info' }), // kube-prometheus's, on some batch pod for hours
    alert('LongAgo', new Date((CREATED - LOOK_BACK_SECONDS - 60) * 1000).toISOString()),
    alert('AfterCreation', '2026-12-05T14:11:00Z'),
    alert('Garbled', 'not a time'),
    null,
  ];
  assert.deepEqual(earliestAlert(alerts, CREATED), { name: 'HighLatency', at: Date.parse('2026-12-05T14:02:00.606Z') / 1000 });
  assert.equal(earliestAlert([], CREATED), null);
  assert.equal(earliestAlert([{ state: 'firing', activeAt: '2026-12-05T14:09:00Z' }], CREATED).name, 'unnamed');
});

test("the start comes from the store's alerts API, through the store's own GET", async () => {
  const asked = [];
  const get = async (url) => { asked.push(url); return answer([alert('HighLatency', '2026-12-05T14:02:00Z')]); };
  const onset = await onsetOf('https://prom.example.com', CREATED, get);
  assert.deepEqual(asked, ['https://prom.example.com/api/v1/alerts']);
  assert.deepEqual(onset, { source: 'alert', alert: 'HighLatency', at: CREATED - 480, guard: 0 });
  assert.equal(onsetLine(onset), 'Start taken from your alert HighLatency, active since 14:02 UTC.');
});

test('with no alert firing, or alerts the store cannot give, the start is the creation time, and the panel asks for the real one', async () => {
  const none = await onsetOf('https://prom.example.com', CREATED, async () => answer([alert('Old', '2026-12-04T10:00:00Z')]));
  assert.deepEqual(none, { source: 'created', at: CREATED, guard: ONSET_GUARD_TICKS, why: 'none' });
  assert.match(onsetLine(none), /^No alert was firing in your store, so Sherlog read the 10 minutes before the incident was created \(14:10 UTC\), taking the first 5 as normal\. If the outage began more than 5 minutes before that, investigate again with the time it started\.$/);
  assert.match(onsetLine({ ...none, guard: 24 }), /judged normal by their first 3 minutes only/); // were a guard switched on
  const refused = async () => { throw new Error('Your monitoring store answered 404.'); };
  for (const get of [refused, async () => ({ status: 'success', data: { groups: [] } }), async () => ({ status: 'error' })]) {
    const unreadable = await onsetOf('https://prom.example.com', CREATED, get);
    assert.deepEqual(unreadable, { source: 'created', at: CREATED, guard: ONSET_GUARD_TICKS, why: 'unreadable' });
    assert.match(onsetLine(unreadable), /^Your store's alerts could not be read, so Sherlog read/);
  }
  assert.equal(onsetLine(undefined), null);
});

test("read from Datadog, whose monitors are not read, the start is the creation time, and the line says why", () => {
  const created = fromCreation(CREATED, 'datadog');
  assert.deepEqual(created, { source: 'created', at: CREATED, guard: ONSET_GUARD_TICKS, why: 'datadog' });
  assert.equal(onsetLine(created), "Datadog's monitors are not read, so Sherlog read the 10 minutes before the incident was created "
    + '(14:10 UTC), taking the first 5 as normal. If the outage began more than 5 minutes before that, investigate again with the time it started.');
});

test('the onset guard finds a fault that began a minute before the stated start, as sim.py does', () => {
  const began = BASELINE_TICKS - 12;
  const steady = Array.from({ length: WINDOW_TICKS }, (_, t) => 10 + 0.1 * (t % 2));
  const doc = { format: 'sherlog-incident/1', tick_seconds: 5, calls: { a: [], b: [] }, metrics: ['q'],
    series: { a: { q: steady.map((v, t) => v + 5 * (t >= began)) }, b: { q: steady } }, logs: [] };
  assert.equal(readDoc(structuredClone(doc)).alarm, null); // the fault is inside "normal", so nothing looks wrong
  const guarded = readDoc(structuredClone(doc), 24); // the engine's guard, off for creation-time starts
  assert.equal(guarded.alarm, BASELINE_TICKS); // already abnormal when the stated start comes
  assert.equal(guarded.baselineEnd, BASELINE_TICKS - 24);
  assert.match(runTool(guarded, 'get_metric', { service: 'a', metric: 'q' }, 'c1').text, /abnormal since t-60s/);
});
