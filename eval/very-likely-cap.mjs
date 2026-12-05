// A guard on "very likely" when no service's latency or error rate is abnormal: pre-registered in
// docs/very-likely-cap-protocol.md, measured here with no model call, and not shipped (it failed its bar;
// docs/ACCURACY.md, A guard on "very likely"). For each window Claude's recorded runs read, as the app reads it
// (eval/app-path.mjs, with the call graph), what the engine's own rules say of latency and error rate over the window
// Claude read, from the alarm to `now` (src/engine/checks.js sustained, the blast-radius check's rule):
// - quiet: the design sample's 60 windows from before any fault (the committed ones, eval/controls-rule.mjs);
// - hidden: the 252 outages with their cause out of sight;
// - real: the 252 outages.
// Their last minute read is already on record (nothing-stands-out-*.jsonl, requests_hurt). eval/score.mjs
// (capFigures) puts both beside Claude's recorded answers. One line per case in eval/records/very-likely-cap.jsonl:
//
//   node eval/very-likely-cap.mjs
import { writeFileSync } from 'node:fs';
import { sustained } from '../src/engine/checks.js';
import { REQUESTS } from '../src/nothing-stands-out.js';
import { appIncident, frozenSample } from './app-path.mjs';
import { AI_SAMPLE, noFaultDocs } from './controls-rule.mjs';
import { docOf } from './nothing-stands-out.mjs';
import { re2Docs } from './re2-docs.mjs';
import { load } from './score.mjs';

export const SETS = ['quiet', 'hidden', 'real'];

/** One case's line: with an alarm, the services whose latency or error rate stayed abnormal in the window Claude
    read (`hurt`), the entry points (called by nobody) that report either (`entries`), and the services that report
    neither (`silent`). */
export function capRow(set, caseId, inc, design) {
  if (inc.alarm === null) return { set, case_id: caseId, design, alarm: null };
  const reports = (s) => inc.measured[s].some((m) => REQUESTS.includes(m));
  return { set, case_id: caseId, design, alarm: inc.alarm, hurt: inc.services.filter((s) => sustained(inc, s, REQUESTS)),
    entries: inc.services.filter((s) => reports(s) && !inc.callers[s].length), silent: inc.services.filter((s) => !reports(s)) };
}

/** Every line: the quiet windows committed (the design 60), then every outage hidden and real. */
export async function capRows(data) {
  const ids = load('re2-truth.jsonl').map((r) => r.case_id);
  const design = new Set(frozenSample(ids, AI_SAMPLE));
  const rows = [];
  for (const set of SETS) {
    for (const id of set === 'quiet' ? Object.keys(data.nofault) : ids) rows.push(capRow(set, id, await appIncident(docOf(set, id, data)), design.has(id)));
  }
  return rows;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const truth = load('re2-truth.jsonl');
  const rows = await capRows({ docs: re2Docs(), nofault: noFaultDocs(), truth: new Map(truth.map((r) => [r.case_id, r.causes])) });
  writeFileSync(new URL('./records/very-likely-cap.jsonl', import.meta.url), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  console.log(`${rows.length} lines`);
}
