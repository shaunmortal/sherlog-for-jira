// What a recorded investigation must give again when this app's own engine replays it (eval/replay.mjs). Shared by
// the simulator's recorded runs and the held-out RE3 runs, whose documents and records the engine of record's
// scripts/jira_replay_export.py writes into eval/fixtures and eval/records.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { readDoc } from '../src/engine/incident.js';
import { runTool } from '../src/engine/tools.js';
import { replay } from './replay.mjs';

function read(path) {
  const bytes = readFileSync(new URL(path, import.meta.url));
  return (path.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString();
}

/** Committed telemetry: { case id: its sherlog-incident/1 document }. */
export const fixture = (name) => JSON.parse(read(`./fixtures/${name}`));
/** Committed records, one JSON object per line. */
export const records = (name) => read(`./records/${name}`).trim().split('\n').map((line) => JSON.parse(line));

/** The verifier became stricter after these runs were recorded: a get_dependencies call then vouched for every
    abnormal neighbour too, and now only for the service it was asked about; a get_logs call then counted lines
    written in the healthy minutes, and where that made it show more, the record says what it shows `now`. Nothing
    else about a call may differ. */
function showsNow(call) {
  if (call.name === 'get_dependencies') return call.shows.filter((s) => s === call.args.service);
  if (call.now === undefined) return call.shows;
  assert.ok(call.name === 'get_logs' && call.now.every((s) => call.shows.includes(s)), `${call.id}: only a logs call may show less now, and never more`);
  return call.now;
}

// one Incident per document for the call-by-call check: reading it is the costly part, and no tool changes it
const incidents = new WeakMap();
const incidentOf = (doc) => incidents.get(doc) ?? incidents.set(doc, readDoc(structuredClone(doc))).get(doc);

/** Replay one recorded run on its document; any difference from the recording throws. Returns the calls made here. */
export async function assertReplays(record, doc) {
  // every recorded call, a hand-over's first investigation included, shows the services it showed
  const inc = incidentOf(doc);
  const made = record.tools.map((t) => runTool(inc, t.name, t.args, t.id));
  made.forEach((call, i) => assert.deepEqual([...call.shows].sort(), showsNow(record.tools[i]), `${call.id} ${call.name}: the services it shows abnormal`));

  const { now, recorded } = await replay(record, doc);
  assert.equal(now.alarm, recorded.alarm, 'alarm');
  assert.equal(now.answer, recorded.answer, 'answer');
  assert.equal(now.escalation, recorded.escalation, 'hand-over');
  assert.deepEqual(now.blast, recorded.blast, 'blast radius of the answer');
  assert.equal(now.calls, recorded.calls, 'tool calls');
  // a suspect is accepted now exactly when it was in the recording and a call it cites still shows it
  const cited = new Map(record.tools.slice(record.tools.map((t) => t.id).lastIndexOf('c0')).map((t) => [t.id, t]));
  const stands = record.causes.map((c) => c.verified && c.evidence.some((id) => cited.has(id) && showsNow(cited.get(id)).includes(c.service)));
  assert.deepEqual(now.verified, stands, 'which suspects the verifier accepts');
  return made;
}
