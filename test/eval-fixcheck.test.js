// Does "the fix is verified" mean it: the fix check's records recomputed by this app's own fix check from the committed
// windows (eval/fixcheck.mjs), and what the scorer counts as a false clear.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoRecords, labRecords, labRows, re2Rows } from '../eval/fixcheck.mjs';
import { fixChecks, load } from '../eval/score.mjs';
import { fixture } from '../eval/recorded.mjs';
import { WINDOW_TICKS } from '../src/engine/incident.js';

const same = (now, name) => {
  const recorded = load(name);
  assert.equal(now.length, recorded.length);
  now.forEach((row, i) => assert.deepEqual(row, recorded[i], `${row.case_id} ${row.rolled_back ?? ''}`));
};

test('the RE2 records are what the fix check gives on each outage and its window 3 minutes on', async () => {
  same(await re2Rows(), 'fixcheck-re2.jsonl');
});

test('the lab records are what the fix check gives after each real rollback', async () => {
  same(await labRecords(), 'fixcheck-lab.jsonl');
});

test('the demo records are what the fix check gives on each outage rolled back at each service', async () => {
  same(await demoRecords(), 'fixcheck-demo.jsonl');
});

test('a false clear is a window said stopped whose outage had not, a false alarm the reverse; unknowns are left out', () => {
  const row = (stopped, cleared, partly = false) => ({ stopped, cleared, partly });
  const rows = [row(false, true), row(false, false), row(false, null), row(true, true), row(true, false), row(null, true),
    row(true, false, true), row(false, false, true), row(null, false, true)];
  assert.deepEqual(fixChecks(rows), {
    windows: 9, unknown: 2, stopped: 3, notStopped: 4, refused: 1, clears: 2, falseClears: 1, falseAlarms: 2,
    symptomsStopped: 1, falseSymptoms: 1,
  });
});

test('"the symptoms stopped" is said only where the check did not clear; on RE2, for a service with nothing still abnormal', () => {
  const rows = ['re2', 'lab', 'demo'].flatMap((s) => load(`fixcheck-${s}.jsonl`));
  assert.ok(rows.every((r) => typeof r.partly === 'boolean' && !(r.partly && r.cleared)));
  for (const r of load('fixcheck-re2.jsonl')) {
    assert.ok(r.rolled_back && !r.still_abnormal.some((x) => x.startsWith(`${r.rolled_back} `)), r.case_id);
  }
  // the demo store's replay never says it (src/demo-store.js)
  assert.ok(load('fixcheck-demo.jsonl').every((r) => !r.partly));
});

test("after a real fix it still said not stopped, the rolled-back service's own reading was up or the incident showed no latency or error rise", async () => {
  const outages = fixture('fixcheck-lab.json.gz');
  const rest = load('fixcheck-lab.jsonl').filter((r) => r.stopped && r.cleared === false && !r.partly);
  assert.ok(rest.length > 0);
  for (const r of rest) {
    if (r.still_abnormal.some((x) => x.startsWith(`${r.rolled_back} `))) continue;
    // the incident checked against itself: what its own last minute showed abnormal
    const [incident] = await labRows(r.case_id, { ...outages[r.case_id], tests: [{ service: r.rolled_back, end: WINDOW_TICKS - 1 }] });
    assert.ok(incident.still_abnormal.length > 0 && incident.still_abnormal.every((x) => / (cpu|memory)$/.test(x)), r.case_id);
  }
});
