// RCAEval RE3, the 81 held-out test outages (code-level faults in three real systems), on the documents the engine of
// record investigated. For every one, this engine must fire the alarm at the recorded tick and give the recorded
// rankings in full: by z-score and by the call-graph rule (eval/records/re3-rankings.jsonl, up to 69 services each).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDoc, zscoreRanking } from '../src/engine/incident.js';
import { graphRanking } from '../src/engine/checks.js';
import { fixture, records } from '../eval/recorded.mjs';

const docs = fixture('re3-docs-81.json.gz');

for (const recorded of records('re3-rankings.jsonl')) {
  let incident; // read once, by whichever of the case's three tests runs first
  const read = () => (incident ??= readDoc(docs[recorded.case_id]));
  const services = recorded.zscore.length;

  test(`${recorded.case_id}: the alarm fires at tick ${recorded.alarm}`, () => {
    assert.deepEqual({ alarm: read().alarm, now: read().now }, { alarm: recorded.alarm, now: recorded.now });
  });
  test(`${recorded.case_id}: the z-score ranking puts ${recorded.zscore[0]} first, and all ${services} services in order`, () => {
    assert.deepEqual(zscoreRanking(read()), recorded.zscore);
  });
  test(`${recorded.case_id}: the call-graph ranking puts ${recorded.graph[0]} first, and all ${services} services in order`, () => {
    assert.deepEqual(graphRanking(read()), recorded.graph);
  });
}
