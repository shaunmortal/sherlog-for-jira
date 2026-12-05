// The guard on "very likely" when no service's latency or error rate is abnormal, measured and not shipped
// (docs/very-likely-cap-protocol.md): what its window lines say on hand-made readings, its records recomputed by this
// app's engine from committed telemetry (eval/very-likely-cap.mjs), and the pre-registered bar that no variant passed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDoc } from '../src/engine/incident.js';
import { quietSigns } from '../src/nothing-stands-out.js';
import { appIncident, frozenSample } from '../eval/app-path.mjs';
import { AI_SAMPLE, noFaultDocs } from '../eval/controls-rule.mjs';
import { capRow, capRows } from '../eval/very-likely-cap.mjs';
import { re2Docs } from '../eval/re2-docs.mjs';
import { CAP_BAR, CAP_VARIANTS, capFigures, load } from '../eval/score.mjs';

const flat = (v) => Array(120).fill(v);
/** `api` calls `db`, both flat, so each reading's noise is its floor (latency 2, CPU 1.5: src/engine/incident.js).
    From tick 60 db's CPU is 8 sd up, which fires the alarm at tick 62 (`now` 66); api's latency is 5 sd up on the
    ticks from `slowFrom` to `slowTo`. Without `requests`, neither reports latency or error rate. */
function incident({ slowFrom = null, slowTo = 120, requests = true } = {}) {
  const slow = (v, i) => (slowFrom !== null && i >= slowFrom && i < slowTo ? v + 10 : v);
  const db = { cpu_pct: flat(40).map((v, i) => (i >= 60 ? v + 12 : v)), memory_mb: flat(300), ...(requests ? { latency_ms: flat(20), error_rate: flat(0) } : {}) };
  const api = { cpu_pct: flat(30), memory_mb: flat(200), ...(requests ? { latency_ms: flat(50).map(slow), error_rate: flat(0) } : {}) };
  return readDoc({ format: 'sherlog-incident/1', tick_seconds: 5, calls: { api: ['db'], db: [] },
    ...(requests ? {} : { metrics: ['cpu_pct', 'memory_mb'] }), series: { api, db } });
}
const line = (inc) => capRow('real', 'x', inc, false);

test('a latency abnormal through the window Claude read and the last minute: in both', () => {
  const inc = incident({ slowFrom: 60 });
  assert.deepEqual([inc.alarm, inc.now], [62, 66]);
  assert.deepEqual(line(inc), { set: 'real', case_id: 'x', design: false, alarm: 62, hurt: ['api'], entries: ['api'], silent: [] });
  assert.deepEqual(quietSigns(inc).requestsHurt, ['api latency_ms']);
});

test('the window Claude read and the last minute read are different readings', () => {
  const late = incident({ slowFrom: 108 }); // slow only in the last minute, after `now`
  assert.deepEqual([line(late).hurt, quietSigns(late).requestsHurt], [[], ['api latency_ms']]);
  const over = incident({ slowFrom: 60, slowTo: 100 }); // slow in the window, back to normal by the last minute
  assert.deepEqual([line(over).hurt, quietSigns(over).requestsHurt], [['api'], []]);
  const brief = incident({ slowFrom: 63, slowTo: 65 }); // 2 ticks of the window: not sustained
  assert.deepEqual(line(brief).hurt, []);
});

test('with no latency or error rate reported, every service is silent and no entry point reports one', () => {
  assert.deepEqual(line(incident({ requests: false })), { set: 'real', case_id: 'x', design: false, alarm: 62, hurt: [], entries: [], silent: ['api', 'db'] });
});

test('no alarm, no line beyond it', () => {
  const quiet = readDoc({ format: 'sherlog-incident/1', tick_seconds: 5, calls: { api: ['db'], db: [] },
    series: { api: { cpu_pct: flat(30), memory_mb: flat(200), latency_ms: flat(50), error_rate: flat(0) },
      db: { cpu_pct: flat(40), memory_mb: flat(300), latency_ms: flat(20), error_rate: flat(0) } } });
  assert.deepEqual(capRow('quiet', 'q', quiet, true), { set: 'quiet', case_id: 'q', design: true, alarm: null });
});

// --- the records ---------------------------------------------------------------------------------------------

const truth = load('re2-truth.jsonl');
const ids = truth.map((r) => r.case_id);
const docs = re2Docs();
const records = load('very-likely-cap.jsonl');

test('the records are what this engine gives on the committed windows and outages, the design 60 marked', async () => {
  const data = { docs, nofault: noFaultDocs(), truth: new Map(truth.map((r) => [r.case_id, r.causes])) };
  assert.deepEqual(await capRows(data), records);
  const design = new Set(frozenSample(ids, AI_SAMPLE));
  assert.deepEqual(records.filter((r) => r.set === 'quiet').map((r) => r.case_id).sort(), [...design].sort());
  assert.ok(records.every((r) => r.design === design.has(r.case_id)));
});

test('without a call graph the window reads the same, and every service that reports latency or error rate is an entry point', async () => {
  // the score takes the lines with the call graph for runs without one, and FRONT as W there (eval/score.mjs); with
  // Loki's logs the document's metrics are the same (test/eval-app-logs.test.js)
  for (const id of frozenSample(ids, AI_SAMPLE)) {
    const inc = await appIncident(docs[id], false);
    const bare = line(inc);
    const kept = records.find((r) => r.set === 'real' && r.case_id === id);
    assert.deepEqual([bare.alarm, bare.hurt, bare.silent], [kept.alarm, kept.hurt, kept.silent], id);
    assert.equal(bare.entries.length + bare.silent.length, inc.services.length, id);
  }
});

test('no pre-registered variant passes its bar, so none ships; the closest fails only on the held-out outages', () => {
  const { variants, bands } = capFigures();
  const share = ([k, n]) => k / n;
  const fails = Object.fromEntries(Object.entries(variants).map(([v, x]) => {
    const { changes, costs } = CAP_BAR[CAP_VARIANTS[v][1]];
    return [v, [x.quiet[0] < changes, share(x.design) > costs, share(x.heldOut) > costs].map((failed, i) => (failed ? ['benefit', 'design', 'held out'][i] : null)).filter(Boolean)];
  }));
  assert.ok(Object.values(fails).every((f) => f.length > 0), JSON.stringify(fails));
  assert.deepEqual(fails.V1, ['held out']);
  assert.deepEqual([variants.V1.quiet[1], variants.V3.quiet[1]], [13, 28], 'the protocol\'s 13 said "very likely" and 28 named alone');
  // its calibration bar held: the bands in order with it applied
  for (const { high, mid, low } of [bands.metricsOnly, bands.all]) assert.ok(share(high) >= share(mid) && share(mid) >= share(low));
});
