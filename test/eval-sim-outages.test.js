// The 176 simulator outages behind the engine of record's 1,100 recorded runs (132 plain, 44 with a decoy), each read
// here from the exact document that engine computed on. For every one, this engine must fire the alarm at the same
// tick, rank the services the same way by z-score and by the call-graph rule, and find the same blast radius for
// the true cause. The expected values are what the Python engine gave (eval/records/sim-outages.jsonl).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDoc, zscoreRanking } from '../src/engine/incident.js';
import { blastRadius, graphRanking } from '../src/engine/checks.js';
import { fixture, records } from '../eval/recorded.mjs';

const docs = fixture('sim-docs-176.json.gz');

for (const outage of records('sim-outages.jsonl')) {
  let incident; // read once, by whichever of the outage's four tests runs first
  const read = () => (incident ??= readDoc(docs[outage.id]));
  const what = `sim ${outage.id}${outage.hard ? ` (decoy on ${outage.decoy})` : ''}`;

  test(`${what}: the alarm fires at tick ${outage.alarm}`, () => {
    assert.deepEqual({ alarm: read().alarm, now: read().now }, { alarm: outage.alarm, now: outage.now });
  });
  test(`${what}: the z-score ranking puts ${outage.zscore[0]} first, and every service after it in order`, () => {
    assert.deepEqual(zscoreRanking(read()), outage.zscore);
  });
  test(`${what}: the call-graph ranking puts ${outage.graph[0]} first, and every service after it in order`, () => {
    assert.deepEqual(graphRanking(read()), outage.graph);
  });
  test(`${what}: ${outage.root}, the true cause, explains ${outage.blast.explained.length} of ${outage.blast.abnormal.length} abnormal services`, () => {
    assert.deepEqual(blastRadius(read(), outage.root), outage.blast);
  });
}
