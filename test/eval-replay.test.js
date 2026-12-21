// The recorded runs behind the README's 92.5%, replayed through this app's own engine at no cost: every one of the
// 252 real outages, one test each (their telemetry is committed in eval/fixtures). Each must give the alarm, the
// answer or hand-over and the blast radius that were recorded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { replay } from '../eval/replay.mjs';
import { showedThen } from '../eval/app-path.mjs';
import { readDoc } from '../src/engine/incident.js';
import { runTool } from '../src/engine/tools.js';
import { load } from '../eval/score.mjs';
import { re2Docs } from '../eval/re2-docs.mjs';

const RECORDED_OUTAGES = 252;
const records = load('re2-sherlog.jsonl');
const docs = re2Docs();

/** The verifier became stricter after these runs: a get_dependencies call now vouches only for the service it was
    asked about. A suspect it alone supported was verified then and is not now; nothing else may differ. */
function stricterOnly(record, now, recorded) {
  return recorded.verified.every((was, i) => was === now.verified[i]
    || (was && !now.verified[i] && record.causes[i].evidence.every((id) => {
      const call = record.tools.slice(record.tools.map((t) => t.id).lastIndexOf('c0')).find((t) => t.id === id);
      return call?.name === 'get_dependencies' ? call.args.service !== record.causes[i].service : !call?.shows.includes(record.causes[i].service);
    })));
}

test('every recorded real outage has its telemetry committed, and nothing else is', () => {
  assert.equal(records.length, RECORDED_OUTAGES);
  assert.deepEqual(Object.keys(docs).sort(), records.map((r) => r.case_id).sort());
});

test('of the 639 logs calls those runs made, 35 show less now that a log is held to the healthy minutes, and none shows more', () => {
  let [calls, less] = [0, 0];
  for (const record of records) {
    const inc = readDoc(structuredClone(docs[record.case_id]));
    for (const t of record.tools.filter((call) => call.name === 'get_logs')) {
      const now = [...runTool(inc, 'get_logs', t.args, t.id).shows];
      // the rule of the recording's day gives what the call showed then; today's never adds to it
      assert.deepEqual(showedThen(inc, t.args.service).sort(), [...t.shows].sort(), `${record.case_id} ${t.id}`);
      assert.ok(now.every((s) => t.shows.includes(s)), `${record.case_id} ${t.id} shows more now`);
      calls += 1;
      less += now.length < t.shows.length;
    }
  }
  assert.deepEqual([calls, less], [639, 35]);
});

for (const record of records) {
  const outcome = record.answer ? `answered ${record.answer}` : 'handed to a person';
  test(`${record.case_id} (${outcome}): the recorded run replays to the same alarm, answer, hand-over and blast radius`, async () => {
    const { now, recorded } = await replay(record, docs[record.case_id]);
    assert.equal(now.alarm, recorded.alarm, 'alarm');
    assert.equal(now.answer, recorded.answer, 'answer');
    assert.equal(now.escalation, recorded.escalation, 'hand-over');
    assert.deepEqual(now.blast, recorded.blast, 'blast radius');
    assert.equal(now.calls, recorded.calls, 'tool calls');
    assert.ok(stricterOnly(record, now, recorded), `verified ${now.verified} vs recorded ${recorded.verified}`);
  });
}
