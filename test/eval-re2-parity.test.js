// The JavaScript engine against the engine of record on every one of the 252 real outages of RCAEval RE2, with no
// model: from the committed telemetry it must find the alarm at the same tick, and rank every service in the same
// order by the z-score rule and by the call-graph rule (the whole ranking, not its top). Three tests per outage, so
// a failure names the outage and the part that diverged. The recorded values are in eval/records/re2-rankings.jsonl.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDoc, zscoreRanking } from '../src/engine/incident.js';
import { graphRanking } from '../src/engine/checks.js';
import { load } from '../eval/score.mjs';
import { re2Docs } from '../eval/re2-docs.mjs';

const docs = re2Docs();
const read = new Map();
/** The outage as this engine reads it, read once for its three tests. */
function incidentOf(caseId) {
  if (!read.has(caseId)) read.set(caseId, readDoc(structuredClone(docs[caseId])));
  return read.get(caseId);
}

for (const recorded of load('re2-rankings.jsonl')) {
  const id = recorded.case_id;
  test(`${id}: the alarm fires at the recorded tick (${recorded.alarm})`, () => {
    assert.equal(incidentOf(id).alarm, recorded.alarm);
  });
  test(`${id}: the z-score rule ranks all ${recorded.zscore.length} services as recorded (${recorded.zscore[0]} first)`, () => {
    assert.deepEqual(zscoreRanking(incidentOf(id)), recorded.zscore);
  });
  test(`${id}: the call-graph rule ranks all ${recorded.graph.length} services as recorded (${recorded.graph[0]} first)`, () => {
    assert.deepEqual(graphRanking(incidentOf(id)), recorded.graph);
  });
}
