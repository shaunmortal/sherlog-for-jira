// What fixed will look like, written before the rollback: does scoring it tell a real fix from one that fixed nothing?
// When a rollback is requested, Sherlog writes down the readings abnormal then (the most abnormal, at most 8), each with
// the limit it must come back under, and signs them in the record (src/run.js expectedOf, src/fix-check.js). The fix
// check then says how many came back. Measured on the fix check's own fixtures (eval/fixcheck.mjs says where each comes
// from), the list written from the incident's 10 minutes and scored on the window after:
//
// - The engine of record's lab, real rollbacks on a real running system: of the culprit, and of a wrong service.
// - Sherlog's demo store, simulated: each outage replayed with each service rolled back.
// - RCAEval RE2, real recordings in which nothing was fixed: each outage 3 minutes on. `on`: the fault's own reading was
//   still up then, as eval/fixcheck.mjs judged it (241 of the 252; in 9 it had faded and 2 recordings ended early).
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON eval/expected.mjs
import { demoGet, verifyDemoFix } from '../src/demo-store.js';
import { SERVICES, WINDOW_TICKS } from '../src/engine/incident.js';
import { EXPECTED_KEPT } from '../src/rollback.js';
import { expectedFromStore } from '../src/run.js';
import DEMO from '../src/samples/demo-outages.js';
import { DEMO_URL } from '../src/settings.js';
import { SherlogError } from '../src/sherlog.js';
import { LAB_FIXTURE, LAB_FROM, RE2_FIXTURE, fixOf, labWindow, shifted, writtenOf } from './fixcheck.mjs';
import { re2Docs } from './re2-docs.mjs';
import { fixture } from './recorded.mjs';
import { load } from './score.mjs';

const HOUR_SECONDS = 3600;
const name = (r) => `${r.service} ${r.metric}`;
/** `up`: the readings written down that did not come back; `unlisted`: readings the check still finds abnormal that
    were not on the list (past its 8, or abnormal only since). */
const row = (id, fixed, written, found) => ({ case_id: id, fixed, cleared: found.cleared, partly: !!found.partly,
  of: written.length, back: found.expected.filter((r) => r.back).length, up: found.expected.filter((r) => !r.back).map(name),
  unlisted: found.still_abnormal.filter((r) => !written.map(name).includes(r)).length });

/** Every real rollback in the lab; `fixed`: it was the culprit's. */
export async function labRows(outages = fixture(LAB_FIXTURE)) {
  const rows = [];
  for (const [id, outage] of Object.entries(outages)) {
    const cut = labWindow(outage);
    const before = cut(WINDOW_TICKS - 1);
    const written = await writtenOf(before, LAB_FROM);
    for (const { service, end } of outage.tests) {
      rows.push({ ...row(id, service === outage.culprit, written, await fixOf(before, cut(end), LAB_FROM, service, written)),
        culprit: outage.culprit, decoy: outage.decoy });
    }
  }
  return rows;
}

/** Every demo outage with every service rolled back, through the app's own replay; `fixed`: it was the root's. */
export async function demoRows() {
  const rows = [];
  for (const [k, { hour, root }] of DEMO.outages.entries()) {
    const at = hour * HOUR_SECONDS + HOUR_SECONDS / 2;
    const written = await expectedFromStore({ url: DEMO_URL, demo: true }, at, demoGet(at));
    for (const service of SERVICES) rows.push(row(`demo-${k + 1}`, service === root, written, await verifyDemoFix(at, service, written)));
  }
  return rows;
}

/** Every RE2 outage 3 minutes on, nothing fixed. One whose own 10 minutes show nothing abnormal at their end has
    nothing to write, as in the app, and is left out. */
export async function re2Rows(docs = re2Docs(), cases = fixture(RE2_FIXTURE)) {
  const on = new Set(load('fixcheck-re2.jsonl').filter((r) => r.stopped === false).map((r) => r.case_id));
  const rows = [];
  for (const [id, doc] of Object.entries(docs)) {
    try {
      const written = await writtenOf(doc);
      rows.push({ ...row(id, false, written, await fixOf(doc, shifted(doc, cases[id].late), undefined, null, written)), on: on.has(id) });
    } catch (err) {
      if (!(err instanceof SherlogError)) throw err;
    }
  }
  return rows;
}

/** Of the rollbacks that fixed it and of those that did not: how many, in how many every reading written down came
    back, in how many none did, and the share of readings that came back over them all. `full`: lists that reached the
    cap, so more readings were abnormal than were written. */
export function figures(rows) {
  const of = (list) => ({ of: list.length, all: list.filter((r) => r.back === r.of).length, none: list.filter((r) => r.back === 0).length,
    readings: list.reduce((n, r) => n + r.of, 0), back: list.reduce((n, r) => n + r.back, 0),
    cleared: list.filter((r) => r.cleared).length, full: list.filter((r) => r.of >= EXPECTED_KEPT).length });
  return { fixed: of(rows.filter((r) => r.fixed)), not: of(rows.filter((r) => !r.fixed)) };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const say = (f) => `${f.of} rollbacks: every reading written down came back in ${f.all}, none in ${f.none}; ${f.back} of ${f.readings} readings came back; `
    + `the check cleared ${f.cleared}; ${f.full} lists were full`;
  const re2 = await re2Rows();
  for (const [name, rows] of [['lab, real rollbacks', await labRows()], ['demo store, replayed', await demoRows()],
    ['RE2, nothing fixed, the fault still on', re2.filter((r) => r.on)], ['RE2, nothing fixed, the fault faded or the recording short', re2.filter((r) => !r.on)]]) {
    const { fixed, not } = figures(rows);
    console.log(`${name}\n  that fixed it: ${say(fixed)}\n  that did not: ${say(not)}`);
  }
}
