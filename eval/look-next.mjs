// When a rollback does not stop the outage, does "look next at" point at what broke? The fix check then says what the
// rollback showed (src/run.js lookNext: plain code on what is still abnormal against the incident's healthy baseline,
// no AI, never a second verdict), and may name one service to look at next. Measured on the fix check's own fixtures
// (eval/fixcheck.mjs says where each comes from):
//
// - The engine of record's lab, real rollbacks on a real running system: every rollback of a service that was not
//   the culprit, which removed nothing of the outage.
// - Sherlog's demo store, simulated: each of its four outages replayed with each of the 10 other services rolled back.
// - RCAEval RE2, real recordings in which nothing was fixed: the service this app's recorded run suspected first
//   (eval/records/re2-app-path.jsonl, with the call graph) is taken as rolled back, and the readings 3 minutes on are
//   what the check reads. No rollback happened there, so this asks less: would the pointer have been right had the
//   team rolled back Sherlog's first suspect and nothing changed. It also holds the opposite case: the first suspect
//   was the cause, and nothing changed (a rollback that did not take effect), where naming another service misleads.
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON eval/look-next.mjs
import { verifyDemoFix } from '../src/demo-store.js';
import { SERVICES, WINDOW_TICKS } from '../src/engine/incident.js';
import DEMO from '../src/samples/demo-outages.js';
import { LAB_FIXTURE, LAB_FROM, RE2_FIXTURE, fixOf, labWindow, shifted } from './fixcheck.mjs';
import { re2Docs } from './re2-docs.mjs';
import { fixture, records } from './recorded.mjs';
import { fold, load } from './score.mjs';

const HOUR_SECONDS = 3600;
const row = (id, rolledBack, cause, found) => ({ case_id: id, rolled_back: rolledBack, cause, cleared: found.cleared, partly: !!found.partly, next: found.next ?? null });

/** Every real rollback in the lab, each checked on the 10 minutes ending 2 minutes after it. */
export async function labRows(outages = fixture(LAB_FIXTURE)) {
  const rows = [];
  for (const [id, outage] of Object.entries(outages)) {
    const cut = labWindow(outage);
    for (const { service, end } of outage.tests) rows.push(row(id, service, outage.culprit, await fixOf(cut(WINDOW_TICKS - 1), cut(end), LAB_FROM, service)));
  }
  return rows;
}

/** The chain on the lab's real rollbacks (labRows): the outages where a service that was not the culprit was rolled
    back first, for real. `pointed`: the check after it named the culprit; `made`: the culprit was then rolled back for
    real, on the same recording; of those, `cleared`: the check said the outage had stopped, `partly`: it said the
    symptoms had stopped with a reading still up, `held`: neither. The lab made the rollbacks in its own fixed order,
    the culprit last: no click in the app chose them. */
export function labChains(rows) {
  const outages = new Map();
  for (const r of rows) outages.set(r.case_id, [...(outages.get(r.case_id) ?? []), r]);
  const chains = { wrong: 0, pointed: 0, made: 0, cleared: 0, partly: 0, held: 0 };
  for (const [first, ...later] of outages.values()) {
    if (first.rolled_back === first.cause) continue;
    chains.wrong += 1;
    if (first.next?.next === first.cause) chains.pointed += 1;
    const fix = later.find((r) => r.rolled_back === r.cause);
    if (!fix) continue;
    chains.made += 1;
    chains[fix.cleared ? 'cleared' : fix.partly ? 'partly' : 'held'] += 1;
  }
  return chains;
}

/** Every demo outage with every service rolled back, through the app's own replay. */
export async function demoRows() {
  const rows = [];
  for (const [k, { hour, root }] of DEMO.outages.entries()) {
    for (const service of SERVICES) rows.push(row(`demo-${k + 1}`, service, root, await verifyDemoFix(hour * HOUR_SECONDS + HOUR_SECONDS / 2, service)));
  }
  return rows;
}

/** The chain a wrong rollback starts on the demo store (src/fix-check.js requestRollback, `next`): each outage with each
    other service rolled back first, then the service that check pointed at, through the app's own replay. `stopped`:
    the chains whose second rollback stopped the outage. */
export async function demoChains() {
  const chains = { wrong: 0, pointed: 0, stopped: 0 };
  for (const { hour, root } of DEMO.outages) {
    const at = hour * HOUR_SECONDS + HOUR_SECONDS / 2;
    for (const service of SERVICES.filter((s) => s !== root)) {
      const next = (await verifyDemoFix(at, service)).next?.next;
      chains.wrong += 1;
      if (next) chains.pointed += 1;
      if (next && (await verifyDemoFix(at, next)).cleared) chains.stopped += 1;
    }
  }
  return chains;
}

/** Every RE2 outage 3 minutes on with nothing fixed, the recorded run's first suspect taken as rolled back; `named`:
    the run named it as the root cause, so a team could have asked for its rollback. A run with no suspect is left out. */
export async function re2Rows(docs = re2Docs(), cases = fixture(RE2_FIXTURE)) {
  const truth = Object.fromEntries(load('re2-truth.jsonl').map((t) => [t.case_id, fold(t.causes[0])]));
  const rows = [];
  for (const run of records('re2-app-path.jsonl').filter((r) => r.graph && r.top)) {
    const doc = docs[run.case_id];
    const service = Object.keys(doc.calls).find((s) => fold(s) === fold(run.top));
    const found = await fixOf(doc, shifted(doc, cases[run.case_id].late), undefined, service);
    rows.push({ ...row(run.case_id, fold(service), truth[run.case_id], { ...found, next: found.next && { ...found.next, next: found.next.next && fold(found.next.next) } }),
      named: fold(run.answer) === fold(service) });
  }
  return rows;
}

/** Of the rollbacks that did not clear: those of a service that was not the cause (`wrong`: how many, and where the
    check then pointed), and those of the cause itself (`right`: how many, and how often another service was named). */
export function figures(rows) {
  const open = rows.filter((r) => !r.cleared);
  const wrong = open.filter((r) => r.rolled_back !== r.cause);
  const right = open.filter((r) => r.rolled_back === r.cause);
  const pointed = (list) => ({ of: list.length, cause: list.filter((r) => r.next?.next === r.cause).length,
    another: list.filter((r) => r.next?.next && r.next.next !== r.cause).length, none: list.filter((r) => !r.next?.next).length });
  return { wrong: pointed(wrong), right: { of: right.length, another: right.filter((r) => r.next?.next).length } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const re2 = await re2Rows();
  for (const [name, rows] of [['lab, real rollbacks', await labRows()], ['demo store, replayed', await demoRows()], ['RE2, nothing fixed', re2],
    ['RE2, nothing fixed, the runs that named a root cause', re2.filter((r) => r.named)]]) {
    const { wrong, right } = figures(rows);
    console.log(`${name}: of ${wrong.of} rollbacks of a service that was not the cause, it pointed at the cause in ${wrong.cause}, at another service in `
      + `${wrong.another}, at none in ${wrong.none}; of ${right.of} of the cause itself that did not clear, it named another service in ${right.another}`);
  }
  const real = labChains(await labRows());
  console.log(`lab, the chain: of ${real.wrong} outages with a wrong service rolled back first, the check pointed at the culprit in ${real.pointed}; the culprit was then rolled back in `
    + `${real.made}: the check said stopped after ${real.cleared}, symptoms stopped after ${real.partly}, neither after ${real.held}`);
  const chains = await demoChains();
  console.log(`demo store, the chain: of ${chains.wrong} wrong rollbacks, the check pointed somewhere in ${chains.pointed}, and the next rollback stopped the outage in ${chains.stopped}`);
}
