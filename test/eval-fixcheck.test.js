// Does "the fix is verified" mean it: the fix check's records recomputed by this app's own fix check from the committed
// windows (eval/fixcheck.mjs), and what the scorer counts as a false clear.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoRecords, labRecords, re2Rows } from '../eval/fixcheck.mjs';
import { fixChecks, load } from '../eval/score.mjs';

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
  const row = (stopped, cleared) => ({ stopped, cleared });
  const rows = [row(false, true), row(false, false), row(false, null), row(true, true), row(true, false), row(null, true)];
  assert.deepEqual(fixChecks(rows), {
    windows: 6, unknown: 1, stopped: 2, notStopped: 3, refused: 1, clears: 2, falseClears: 1, falseAlarms: 1,
  });
});
