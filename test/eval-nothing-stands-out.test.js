// "Nothing stands out" (src/nothing-stands-out.js): the rule on hand-made readings, its records recomputed by this
// app's engine from committed telemetry (eval/nothing-stands-out.mjs), and the demo outages it must never stop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDoc } from '../src/engine/incident.js';
import { CALM_Z, WEAK_Z, nothingStandsOut, quietLastMinute, quietSigns } from '../src/nothing-stands-out.js';
import { DEMO_QUERIES } from '../src/run.js';
import { demoGet } from '../src/demo-store.js';
import { fetchDocument } from '../src/engine/prometheus.js';
import { DEMO_URL } from '../src/settings.js';
import SAMPLE from '../src/samples/checkout-outage.js';
import { appIncident, frozenSample } from '../eval/app-path.mjs';
import { AI_SAMPLE, noFaultDocs } from '../eval/controls-rule.mjs';
import { SETS, docOf, nothingRow } from '../eval/nothing-stands-out.mjs';
import { measuredCost, plan as aiPlan, runCase } from '../eval/nothing-stands-out-ai.mjs';
import { re2Docs } from '../eval/re2-docs.mjs';
import { load } from '../eval/score.mjs';

const flat = (v) => Array(120).fill(v);
/** Two services, `api` calling `db`, flat, so each reading's noise is its floor (CPU 1.5, memory 6 and latency 2:
    src/engine/incident.js). From tick 60 on db's `metric` sits `jump` above its level, and with `slow` api's latency. */
function incident(metric, jump, { slow = 0, requests = true } = {}) {
  const db = { cpu_pct: flat(40), memory_mb: flat(300), ...(requests ? { latency_ms: flat(20), error_rate: flat(0) } : {}) };
  db[metric] = db[metric].map((v, i) => (i >= 60 ? v + jump : v));
  const api = { cpu_pct: flat(30), memory_mb: flat(200),
    ...(requests ? { latency_ms: flat(50).map((v, i) => (i >= 60 ? v + slow : v)), error_rate: flat(0) } : {}) };
  return readDoc({ format: 'sherlog-incident/1', tick_seconds: 5, calls: { api: ['db'], db: [] },
    ...(requests ? {} : { metrics: ['cpu_pct', 'memory_mb'] }), series: { api, db } });
}

test('a weak alarm: the strongest reading under 10 standard deviations, whatever else moved', () => {
  const inc = incident('cpu_pct', 12, { slow: 10 }); // db's CPU 8 sd up; api's latency 5 sd up, still at the end
  assert.ok(inc.alarm !== null);
  assert.deepEqual(quietSigns(inc).requestsHurt, ['api latency_ms']);
  assert.deepEqual(nothingStandsOut(inc), { why: 'weak', service: 'db', metric: 'cpu_pct', z: 8 });
  assert.ok(WEAK_Z > 8);
});

test('a calm alarm: a reading between 10 and 30 standard deviations that slows nobody down', () => {
  const inc = incident('memory_mb', 120); // 20 sd of memory, no latency or error rate abnormal
  assert.deepEqual(quietSigns(inc).requestsHurt, []);
  assert.deepEqual(nothingStandsOut(inc), { why: 'calm', service: 'db', metric: 'memory_mb', z: 20 });
  // the same reading with requests hurting at the end, or at 30, stands out
  assert.equal(nothingStandsOut(incident('memory_mb', 120, { slow: 10 })), null);
  assert.equal(quietSigns(incident('memory_mb', 6 * CALM_Z)).strongest.z, CALM_Z);
  assert.equal(nothingStandsOut(incident('memory_mb', 6 * CALM_Z)), null);
});

test('with no latency or error rate reported, only the weak clause can hold', () => {
  const inc = incident('memory_mb', 120, { requests: false });
  assert.equal(quietSigns(inc).requestsHurt, null);
  assert.equal(quietLastMinute(inc), false);
  assert.equal(quietLastMinute(incident('memory_mb', 120)), true);
  assert.equal(quietLastMinute(incident('cpu_pct', 0)), false); // no alarm
  assert.equal(nothingStandsOut(inc), null);
  assert.equal(nothingStandsOut(incident('cpu_pct', 12, { requests: false }))?.why, 'weak');
});

test('no alarm, nothing to say: the run already ends there', () => {
  const inc = incident('cpu_pct', 0);
  assert.equal(inc.alarm, null);
  assert.equal(quietSigns(inc), null);
  assert.equal(nothingStandsOut(inc), null);
});

test("the demo store's six outages and the sample always stand out, so a demo never ends there, nor is said outside its record", async () => {
  for (let hour = 0; hour < 6; hour += 1) {
    const at = 1_765_000_000 + hour * 3600;
    const inc = readDoc(await fetchDocument({ url: DEMO_URL, queries: DEMO_QUERIES, simulated: true }, at, demoGet(at)));
    assert.equal(nothingStandsOut(inc), null, `hour ${hour}`);
    assert.equal(quietLastMinute(inc), false, `hour ${hour}`);
  }
  assert.equal(nothingStandsOut(readDoc(structuredClone(SAMPLE))), null);
  assert.equal(quietLastMinute(readDoc(structuredClone(SAMPLE))), false);
});

// --- the records ---------------------------------------------------------------------------------------------

const truth = load('re2-truth.jsonl');
const ids = truth.map((r) => r.case_id);
const design = new Set(frozenSample(ids, AI_SAMPLE));
const docs = re2Docs();
const data = { docs, nofault: noFaultDocs(), truth: new Map(truth.map((r) => [r.case_id, r.causes])) };
const records = Object.fromEntries(SETS.map((set) => [set, load(`nothing-stands-out-${set}.jsonl`)]));

test('every RE2 test case has a line in each set, and the design sample is the frozen 60 the AI controls ran', () => {
  for (const set of SETS) {
    assert.deepEqual(records[set].map((r) => r.case_id), ids, set);
    assert.deepEqual(records[set].filter((r) => r.design).map((r) => r.case_id).sort(), [...design].sort(), set);
  }
  const ai = new Set(load('controls-ai.jsonl').filter((r) => r.control === 'no-fault').map((r) => r.case_id));
  assert.deepEqual([...ai].sort(), [...design].sort());
});

test('the outage records, real and with the cause hidden, are what this engine gives on the committed outages', async () => {
  for (const set of ['real', 'hidden']) {
    for (const row of records[set]) assert.deepEqual(nothingRow(row.case_id, await appIncident(docOf(set, row.case_id, data)), row.design), row, `${set} ${row.case_id}`);
  }
});

test('the quiet records are what this engine gives on the committed windows (the 60 of the design sample)', async () => {
  for (const [id, doc] of Object.entries(data.nofault)) {
    assert.deepEqual(nothingRow(id, await appIncident(doc), true), records.quiet.find((r) => r.case_id === id), id);
  }
});

test('the rule reads no call graph: on the app path\'s 60 outages without one, it stops the same', async () => {
  for (const id of design) assert.equal(!!nothingStandsOut(await appIncident(docs[id], false)), records.real.find((r) => r.case_id === id).nothing, id);
});

// --- the AI script (eval/nothing-stands-out-ai.mjs): never run in CI, it costs money --------------------------------

const reply = (calls) => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: calls } }], usage: { input_tokens: 1, output_tokens: 1 } });
const submitting = (service) => reply([{ id: 's', type: 'function', function: { name: 'submit_ranking', arguments: JSON.stringify({
  causes: [{ service, fault_type: 'unknown', reason: 'test', confidence: 0.9, evidence: ['c0'] }], ticket_note: 'n', customer_update: 'u' }) } }]);

test('the AI script runs only cases held out from the design, 20 per system, each in the three sets in turn', () => {
  const runs = aiPlan(ids);
  assert.equal(runs.length, 180);
  assert.ok(runs.every((t) => !design.has(t.id)));
  assert.deepEqual(runs.slice(0, 3).map((t) => t.control), ['no-fault', 'root-hidden', 'real']);
  assert.deepEqual(Object.fromEntries(Object.entries(Object.groupBy(runs, (t) => t.id.split('-')[1])).map(([s, l]) => [s, l.length])), { ob: 60, ss: 60, tt: 60 });
  assert.ok(measuredCost(runs) > 0);
});

test("the AI script's line is the controls' line, with whether the frozen rule stops that case", async () => {
  const stopped = records.real.find((r) => r.nothing && !r.design);
  const row = await runCase({ control: 'real', id: stopped.case_id }, async () => submitting(stopped.strongest.service), data);
  assert.equal(row.nothing, true);
  assert.equal(row.answer, stopped.strongest.service);
  const through = records.real.find((r) => !r.nothing && !r.design);
  assert.equal((await runCase({ control: 'real', id: through.case_id }, async () => submitting('x'), data)).nothing, false);
});
