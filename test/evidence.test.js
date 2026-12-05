// What a run keeps of the telemetry itself (src/evidence.js): the no-AI first look and a 24-point outline of one
// reading. Checked on the recorded incidents the engine's own tests use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { OUTLINE_POINTS, firstLookOf, outlineAfter, outlineOf, readingOf, withAfter } from '../src/evidence.js';
import { graphRanking } from '../src/engine/checks.js';
import { readDoc, zscoreRanking } from '../src/engine/incident.js';
import { runTool } from '../src/engine/tools.js';

const parity = JSON.parse(readFileSync(new URL('./fixtures/engine-parity.json', import.meta.url), 'utf8'));
const incident = (name) => readDoc(structuredClone(parity.incidents[name].doc));
const flat = (v) => Array(120).fill(v);
// two services that call nobody, as a store with no call graph gives them: the database's memory grows
const NO_GRAPH = { format: 'sherlog-incident/1', tick_seconds: 5, calls: { api: [], db: [] }, metrics: ['latency_ms', 'memory'],
  series: { api: { latency_ms: flat(20), memory: flat(300) }, db: { memory: [...Array(80).fill(100), ...Array(40).fill(180)] } } };

test('with a call graph the first look is the graph ranking, which can differ from the loudest service', () => {
  const inc = incident('sample');
  const look = firstLookOf(inc);
  assert.equal(look.by, 'graph');
  assert.deepEqual(look.suspects.map((s) => s.service), graphRanking(inc).slice(0, 3));
  assert.equal(zscoreRanking(inc)[0], 'cart'); // the loudest is not the first suspect here
  assert.deepEqual(look.suspects[0], { service: 'cache', metric: 'latency_ms', normal: 2.03, now: 402 });
});

test('with no call graph the first look is the z-score ranking, and a service that is not abnormal is not a suspect', () => {
  const look = firstLookOf(readDoc(structuredClone(NO_GRAPH)));
  assert.deepEqual(look, { by: 'zscore', suspects: [{ service: 'db', metric: 'memory', normal: 100, now: 180 }] });
  // two abnormal services of the shop's eleven: the third place stays empty rather than name a healthy one
  assert.deepEqual(firstLookOf(incident('payment-errors')).suspects.map((s) => s.service), ['payment', 'checkout']);
});

test('the first look holds at most three suspects, and only names and rounded levels', () => {
  const look = firstLookOf(incident('db-cpu-decoy'));
  assert.equal(look.suspects.length, 3);
  for (const s of look.suspects) {
    assert.deepEqual(Object.keys(s), ['service', 'metric', 'normal', 'now']);
    assert.equal(s.now, Number(s.now.toPrecision(3)));
  }
});

test('an outline is 24 points, each the mean of 25 seconds, rounded: a shape, not the readings', () => {
  const ramp = Array.from({ length: 120 }, (_, k) => 1000 + k); // 1000, 1001, … 1119
  const outline = outlineOf(ramp);
  assert.equal(outline.length, OUTLINE_POINTS);
  assert.equal(outline[0], 1000); // the mean of 1000..1004 is 1002, kept to 3 significant digits
  assert.equal(outline[23], 1120); // the mean of 1115..1119 is 1117
  assert.deepEqual(outlineOf(flat(0)), Array(24).fill(0));
});

test("the root cause's worst reading is outlined over the incident's 10 minutes; no answer, no reading", () => {
  const inc = incident('checkout-latency-decoy');
  const reading = readingOf(inc, 'recommend');
  assert.deepEqual(Object.keys(reading), ['service', 'metric', 'normal', 'now', 'nowPoint', 'before']);
  assert.deepEqual([reading.service, reading.metric, reading.normal], ['recommend', 'memory_mb', 379]);
  assert.equal(reading.before.length, 24);
  assert.ok(reading.before[0] < 390 && reading.before[23] > 450, 'the memory rose');
  assert.equal(readingOf(inc, null), null); // handed to a person
  assert.equal(readingOf(inc, 'not-a-service'), null);
});

test("the reading keeps the level Claude's own call read just after the alarm, and which point of the outline holds it", () => {
  const inc = incident('checkout-latency-decoy');
  const reading = readingOf(inc, 'recommend');
  assert.deepEqual([inc.alarm, inc.now], [77, 81]); // read up to 20 s after the alarm
  assert.deepEqual([reading.now, reading.nowPoint], [464, 16]); // tick 81 is in the 17th point, ticks 80 to 84
  assert.match(runTool(inc, 'get_metric', { service: 'recommend', metric: 'memory_mb' }, 'c1').text, /; now 464\.?\d*;/);
  assert.equal(reading.now, Number(inc.series.recommend.memory_mb[inc.now].toPrecision(3)));
});

test('after the rollback the same reading is outlined again; one no longer reported, or no reading, gives nothing', () => {
  const inc = incident('checkout-latency-decoy');
  const reading = readingOf(inc, 'recommend');
  assert.deepEqual(outlineAfter(incident('healthy'), reading).length, 24);
  assert.ok(Math.max(...outlineAfter(incident('healthy'), reading)) < 400, 'back near its healthy level');
  assert.equal(outlineAfter(readDoc(structuredClone(NO_GRAPH)), reading), null);
  assert.equal(outlineAfter(inc, null), null);
  assert.equal(outlineAfter(inc, { service: 'recommend', metric: 'no_such_metric' }), null);
});

test('a fix check sets the outline after the rollback, and one that got none takes an earlier one away', () => {
  const reading = { service: 'cart', metric: 'latency_ms', normal: 12, now: 390, nowPoint: 19, before: [12, 400] };
  const checked = withAfter(reading, [400, 13]);
  assert.deepEqual(checked, { ...reading, after: [400, 13] });
  assert.deepEqual(withAfter(checked, [13, 12]).after, [13, 12]); // checked again: the newer outline
  assert.deepEqual(withAfter(checked, undefined), reading); // no outline this time: none is shown
  assert.deepEqual(withAfter({ ...reading, extra: 'never kept' }, null), reading);
  // a run saved before the reading kept its level at the alarm stays as it was, with nothing made up for it
  const older = { service: 'cart', metric: 'latency_ms', normal: 12, before: [12, 400] };
  assert.deepEqual(withAfter(older, [400, 13]), { ...older, after: [400, 13] });
});
