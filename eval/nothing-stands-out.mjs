// The "nothing stands out" rule (src/nothing-stands-out.js), frozen, on this app's monitoring path (eval/app-path.mjs,
// with the call graph), no AI. Three sets, each the 252 RE2 test cases, with `design` marking the frozen 60-case
// sample (eval/app-path.mjs frozenSample) the rule's thresholds were chosen on; the rest were held out until then:
// - quiet: the 10 minutes ending 60 s before each fault was injected (cut as eval/controls-rule.mjs says);
// - hidden: each outage with its cause gone from the store and the call graph (eval/controls-rule.mjs);
// - real: each outage as the app reads it.
// Writes eval/records/nothing-stands-out-{quiet,hidden,real}.jsonl, and as checks the rule was not designed on:
// - late.jsonl: each RE2 outage read with its start stated LATE_SECONDS late, so its healthy baseline already holds
//   that much of the outage (from the 3 later minutes eval/fixcheck.mjs committed); RE2 states every start exactly;
// - re3.jsonl, the 81 RE3 outages (code-level faults) as the app reads them;
// - sim.jsonl, the simulator's 176 outages (the shop behind the demo store and the sample), as read.
// eval/score.mjs scores them.
//
//   node eval/nothing-stands-out.mjs NO_FAULT_DOCS_DIR
import { readFileSync, writeFileSync } from 'node:fs';
import { TICK_SECONDS, readDoc } from '../src/engine/incident.js';
import { graphRanking } from '../src/engine/checks.js';
import { nothingStandsOut, quietSigns } from '../src/nothing-stands-out.js';
import { appIncident, frozenSample, withoutServices } from './app-path.mjs';
import { AI_SAMPLE, hiddenOf } from './controls-rule.mjs';
import { RE2_FIXTURE, shifted } from './fixcheck.mjs';
import { re2Docs } from './re2-docs.mjs';
import { fixture } from './recorded.mjs';
import { load } from './score.mjs';

export const SETS = ['quiet', 'hidden', 'real'];
const round1 = (x) => Math.round(10 * x) / 10;

/** One case's line from its Incident: the alarm, and when it fires, whether nothing stands out, which clause held,
    and what it saw. */
export function nothingRow(caseId, inc, design) {
  if (inc.alarm === null) return { case_id: caseId, design, alarm: null };
  const { strongest, requestsHurt } = quietSigns(inc);
  const verdict = nothingStandsOut(inc);
  return { case_id: caseId, design, alarm: inc.alarm, nothing: !!verdict, why: verdict?.why ?? null,
    strongest: { ...strongest, z: round1(strongest.z) }, requests_hurt: requestsHurt?.length ?? null };
}

/** The telemetry of each set's case `id`: `nofault` the quiet windows, `docs` the outages, `truth` causes by id. */
export function docOf(set, id, { nofault, docs, truth }) {
  if (set === 'quiet') return nofault[id];
  return set === 'hidden' ? withoutServices(docs[id], hiddenOf(docs[id], truth.get(id))) : docs[id];
}

async function main(dir) {
  const truth = load('re2-truth.jsonl');
  const ids = truth.map((r) => r.case_id);
  const design = new Set(frozenSample(ids, AI_SAMPLE));
  const data = { docs: re2Docs(), truth: new Map(truth.map((r) => [r.case_id, r.causes])),
    nofault: Object.fromEntries(ids.map((id) => [id, JSON.parse(readFileSync(`${dir}/${id}.json`, 'utf8'))])) };
  for (const set of SETS) {
    const rows = [];
    for (const id of ids) rows.push(nothingRow(id, await appIncident(docOf(set, id, data)), design.has(id)));
    write(set, rows);
  }
  write('late', await lateRows(data.docs));
  write('re3', await re3Rows());
  write('sim', simRows());
}

export const LATE_SECONDS = [15, 30, 60];

/** Each RE2 outage with its start stated late: whether the alarm fires, whether nothing stands out, and the no-AI
    first look's first suspect (would an investigation still have found the cause?). */
export async function lateRows(docs = re2Docs(), cases = fixture(RE2_FIXTURE)) {
  const rows = [];
  for (const seconds of LATE_SECONDS) {
    for (const [id, { late }] of Object.entries(cases)) {
      const inc = await appIncident(shifted(docs[id], late, seconds / TICK_SECONDS));
      rows.push(inc.alarm === null ? { case_id: id, late_s: seconds, alarm: null }
        : { case_id: id, late_s: seconds, alarm: inc.alarm, nothing: !!nothingStandsOut(inc), rule_top: graphRanking(inc)[0] });
    }
  }
  return rows;
}

// the checks beyond RE2, from committed telemetry: RE3 as the app reads it, and the simulator's documents as read
export const re3Rows = () => Promise.all(Object.entries(fixture('re3-docs-81.json.gz'))
  .map(async ([id, doc]) => nothingRow(id, await appIncident(doc), false)));
export const simRows = () => Object.entries(fixture('sim-docs-176.json.gz')).map(([id, doc]) => nothingRow(id, readDoc(doc), false));

function write(set, rows) {
  writeFileSync(new URL(`./records/nothing-stands-out-${set}.jsonl`, import.meta.url), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const fired = rows.filter((r) => r.alarm !== null);
  console.log(`${set}: alarm on ${fired.length} of ${rows.length}, nothing stands out on ${fired.filter((r) => r.nothing).length}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!process.argv[2]) throw new Error('usage: nothing-stands-out.mjs NO_FAULT_DOCS_DIR');
  await main(process.argv[2]);
}
