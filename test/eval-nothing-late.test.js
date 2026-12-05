// "Nothing stands out" on what it was not designed on, recomputed by this app's engine from committed telemetry
// (eval/nothing-stands-out.mjs): each RE2 outage with its start stated late, RE3's outages and the simulator's. A file
// of its own, so its thousand windows are read beside the other tests rather than after them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LATE_SECONDS, lateRows, re3Rows, simRows } from '../eval/nothing-stands-out.mjs';
import { load } from '../eval/score.mjs';

test('the starts stated late are what this engine gives, each RE2 outage at each lateness', async () => {
  const records = load('nothing-stands-out-late.jsonl');
  assert.deepEqual(records.map((r) => r.late_s), LATE_SECONDS.flatMap((s) => Array(252).fill(s)));
  assert.deepEqual(await lateRows(), records);
});

test("RE3's outages, as the app reads them, and the simulator's are what this engine gives", async () => {
  assert.deepEqual(await re3Rows(), load('nothing-stands-out-re3.jsonl'));
  assert.deepEqual(simRows(), load('nothing-stands-out-sim.jsonl'));
});
