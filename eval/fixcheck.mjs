// Does "the fix is verified" mean it? This app's own fix check (verifyStoreFix in src/run.js: plain code, no AI) on
// recorded windows where the outage had stopped and where it had not. The check says the outage stopped when no
// reading's last minute is still EVIDENCE_Z above the incident's healthy baseline, and refuses to judge (no healthy
// baseline) when the incident's own last minute shows nothing abnormal. When it does not say stopped, it may say the
// outage's symptoms stopped instead (`partly`, src/run.js symptomsStopped: no latency or error rate abnormal, the
// rolled-back service back to normal, only another service's CPU or memory still up), which is never a clear. A team
// store is read as eval/app-path.mjs serves one (four metrics, through the app's fetchDocument); the demo store
// through its own replay, which never says it.
//
// - RCAEval RE2, real recordings with no fix: each of the 252 test outages, then the 10 minutes ending 3 minutes after
//   its window (8 minutes after the fault was injected). RE2 holds no recovery: its recordings end 12 minutes after
//   the injection, and of the 229 faults whose own reading rose 10 standard deviations or more above its 9 minutes
//   before, none had come back below 3 in the recording's last minute (the rest rose little or not at all). Cut by the
//   engine of record's converter with the stated time moved 3 minutes later: `python -I -B
//   scripts/benchmark/convert.py TASKS/re2-ob OUT --shift-seconds 180`, and the same for re2-ss and re2-tt. Three
//   minutes is as far as the fixtures' size allows for all 252. Checked locally at every minute from 1 to 7 (the end
//   of the recordings), it said stopped on none of the 240 whose fault was still showing at the end, and only on one
//   whose fault never clearly showed (re2-tt-0030, at 1 and 4 minutes). The outage counts as still on when the
//   fault's own reading (the benchmark's indicator: the cause's CPU, memory, disk, sockets or latency) is FAULT_Z
//   above its healthy baseline in the minute the check judges; when it is not, whether it was still on is unknown.
// - The engine of record's lab, real rollbacks on a real running system (its runs/real): 30 outages on eight services
//   under steady load, every service a method named first rolled back for real, the culprit last, and 2 minutes of
//   telemetry after each. Rolling back the culprit removed its fault, so the outage stopped; rolling back any other
//   service removed nothing of the outage. A hard outage keeps a decoy on elsewhere (a batch job or a cache warm-up).
//   The 10 s between two rollbacks, after a rolled-back decoy was restored, were not recorded; they fall outside the
//   minute the check judges.
// - Sherlog's demo store, simulated: its four outages, each rolled back at every one of the shop's 11 services through
//   the app's own replay (verifyDemoFix). Rolling back the root replays the outage without its fault; any other
//   service leaves the outage exactly as it was, so those can only be not stopped.
//
// No source has traffic dropping without a fix: RE2's, the lab's and the simulator's load is steady.
//
//   node eval/fixcheck.mjs [RE2_LATE_DOCS_DIR ENGINE_RUNS_REAL_DIR]
//
// With the two directories it first writes the fixtures (only what the check reads); either way it writes the records
// eval/records/fixcheck-{re2,lab,demo}.jsonl from the committed fixtures.
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { isDeepStrictEqual } from 'node:util';
import { SherlogError } from '../src/sherlog.js';
import { expectedFromStore, verifyStoreFix } from '../src/run.js';
import { verifyDemoFix } from '../src/demo-store.js';
import { BASELINE_TICKS, SERVICES, WINDOW_TICKS } from '../src/engine/incident.js';
import { fmean, pstdev } from '../src/engine/pynum.js';
import { EVIDENCE_Z } from '../src/engine/tools.js';
import DEMO from '../src/samples/demo-outages.js';
import { END, QUERIES, storeOf } from './app-path.mjs';
import { load } from './score.mjs';
import { re2Docs } from './re2-docs.mjs';
import { fixture } from './recorded.mjs';

export const RE2_FIXTURE = 'fixcheck-re2.json.gz';
export const LAB_FIXTURE = 'fixcheck-lab.json.gz';
const LATE_TICKS = 36; // 3 minutes after the outage's window
const RECENT_TICKS = 12; // the last minute, the one the check judges
const FAULT_Z = EVIDENCE_Z;
const FLOOR_SHARE = 0.01; // an upload's own metric's noise floor: 1% of its level (src/engine/incident.js)
const FLOOR_MIN = 1e-6;
const INDICATOR = { cpu: 'cpu', mem: 'mem', disk: 'diskio', socket: 'socket', delay: 'latency_ms', loss: 'latency_ms' };
const RE2_METRICS = ['latency_ms', 'error_rate', 'cpu', 'mem']; // what eval/app-path.mjs serves of an RE2 case
const LAB_METRICS = ['latency_ms', 'error_rate', 'cpu_pct', 'memory_mb'];
export const LAB_FROM = Object.fromEntries(LAB_METRICS.map((m) => [m, [m, 1]]));
const HOUR_SECONDS = 3600;

const mapSeries = (series, f) => Object.fromEntries(Object.entries(series).map(([s, ms]) => [s, Object.fromEntries(Object.entries(ms).map(([m, v]) => [m, f(v, s, m)]))]));
const round1 = (x) => Math.round(10 * x) / 10;

/** The fix check's answer, whether it said only the outage's symptoms stopped (`partly`, never a clear), or null with
    the reason when it refuses to judge. */
async function verdict(checking) {
  try {
    const { cleared, partly = false, still_abnormal: still } = await checking;
    return { cleared, partly, still_abnormal: still };
  } catch (err) {
    if (!(err instanceof SherlogError)) throw err;
    return { cleared: null, refused: err.message };
  }
}

/** The app's fix check on a team store that holds `before` for the incident's 10 minutes and `after` for the last 10,
    `service` rolled back. */
export const fixOf = (before, after, from, service = null, expected = null) => verifyStoreFix(teamStore(before),
  END, END, storeOf(before, from), 0, null, service, storeOf(after, from), expected);
const teamStore = (before) => ({ url: 'https://prom.example', config: { queries: QUERIES, calls: before.calls } });

/** What fixed will look like, written from `before` as the app writes it when a rollback is requested. */
export const writtenOf = (before, from) => expectedFromStore(teamStore(before), END, storeOf(before, from));
const check = (before, after, from, service = null) => verdict(fixOf(before, after, from, service));

// --- RCAEval RE2 ------------------------------------------------------------------------------------------------

/** The fault's own reading in the last minute, in standard deviations above its healthy baseline (an upload's
    floor: 1% of its level), or null when the outage's window does not have it. */
function faultZ(doc, { service, metric, last }) {
  const base = doc.series[service]?.[metric]?.slice(0, BASELINE_TICKS);
  if (!base || !last) return null;
  const mean = fmean(base);
  return (fmean(last) - mean) / Math.max(pstdev(base), FLOOR_SHARE * Math.abs(mean), FLOOR_MIN);
}

/** The RE2 outage `doc` read `ticks` later (up to the 3 minutes its `late` readings hold), nothing fixed. */
export const shifted = (doc, late, ticks = LATE_TICKS) => ({ calls: doc.calls,
  series: mapSeries(late, (v, s, m) => [...doc.series[s][m].slice(ticks), ...v.slice(0, ticks)]) });

/** One RE2 outage checked 3 minutes on, with nothing fixed. Nothing was rolled back, so the service taken as rolled
    back is the one most in favour of saying the symptoms stopped: the first whose readings are all back to normal
    (said for it, it is said for any such service; never for one with a reading still abnormal), none when no
    service's are. */
export async function re2Row(caseId, doc, { fault, late }) {
  const z = faultZ(doc, fault);
  const after = shifted(doc, late);
  const [first] = Object.keys(doc.calls);
  let found = await check(doc, after, undefined, first); // usually the one: checked again only when it is not
  const service = Object.keys(doc.calls).find((s) => !(found.still_abnormal ?? []).some((r) => r.split(' ')[0] === s)) ?? null;
  if (service !== first) found = await check(doc, after, undefined, service);
  return { case_id: caseId, fault: `${fault.service} ${fault.metric}`, fault_z: z === null ? null : round1(z),
    stopped: z !== null && z >= FAULT_Z ? false : null, rolled_back: service, ...found };
}

export async function re2Rows(docs = re2Docs(), cases = fixture(RE2_FIXTURE)) {
  const rows = [];
  for (const { case_id: id } of load('re2-truth.jsonl')) rows.push(await re2Row(id, docs[id], cases[id]));
  return rows;
}

/** What the check reads of each RE2 case's 3 later minutes, and the fault's own reading in their last minute (none
    when the recording ended early: the converter then held its last reading, which says nothing). The later
    document's first 7 minutes must be the outage's last 7, as the converter cut both from one recording. */
function re2Fixture(dir) {
  const docs = re2Docs();
  const stats = readFileSync(`${dir}/stats.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const early = new Set(stats.filter((s) => s.ticks_without_data > 0).map((s) => s.case_id));
  return Object.fromEntries(load('re2-truth.jsonl').map(({ case_id: id, causes: [service], fault }) => {
    const doc = docs[id];
    const late = JSON.parse(readFileSync(`${dir}/${id}.json`, 'utf8'));
    const kept = Object.keys(doc.series).filter((s) => s in late.series); // a store's queries keep to its call graph
    const both = (s) => RE2_METRICS.filter((m) => m in doc.series[s] && m in late.series[s]); // the check reads no other
    const series = Object.fromEntries(kept.map((s) => [s, Object.fromEntries(both(s).map((m) => {
      const v = late.series[s][m];
      if (!isDeepStrictEqual(v.slice(0, WINDOW_TICKS - LATE_TICKS), doc.series[s][m].slice(LATE_TICKS))) {
        throw new Error(`${id} ${s} ${m}: the later window does not continue the outage's`);
      }
      return [m, v.slice(WINDOW_TICKS - LATE_TICKS)];
    }))]));
    const metric = INDICATOR[fault];
    const last = early.has(id) ? null : late.series[service]?.[metric]?.slice(-RECENT_TICKS) ?? null;
    return [id, { fault: { service, metric, last }, late: series }];
  }));
}

// --- the engine of record's lab -----------------------------------------------------------------------------

/** The 10 minutes of a lab outage's recording that end at tick `end`: its own window ends at WINDOW_TICKS - 1. */
export const labWindow = ({ calls, series }) => (end) => ({ calls, series: mapSeries(series, (v) => v.slice(end + 1 - WINDOW_TICKS, end + 1)) });

/** Each real rollback of one lab outage, checked on the 10 minutes ending 2 minutes after it. */
export async function labRows(id, { calls, culprit, decoy, series, tests }) {
  const cut = labWindow({ calls, series });
  const before = cut(WINDOW_TICKS - 1);
  const rows = [];
  for (const { service, end } of tests) {
    rows.push({ case_id: id, rolled_back: service, culprit, decoy, stopped: service === culprit, ...(await check(before, cut(end), LAB_FROM, service)) });
  }
  return rows;
}

export async function labRecords(outages = fixture(LAB_FIXTURE)) {
  const rows = [];
  for (const [id, outage] of Object.entries(outages)) rows.push(...(await labRows(id, outage)));
  return rows;
}

/** Each lab outage as one recording: its window, the readings while it was investigated, then each rollback's 2
    minutes in the order they were made; `end` is the tick each rollback was judged at. */
function labFixture(dir) {
  const lines = readFileSync(`${dir}/outages.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return Object.fromEntries(lines.map((o) => {
    const doc = JSON.parse(readFileSync(`${dir}/${o.doc}`, 'utf8'));
    const parts = [doc.series, o.during, ...Object.values(o.rollbacks).map((r) => r.after)];
    const series = mapSeries(doc.series, (_, s, m) => parts.flatMap((p) => p[s][m]));
    let end = WINDOW_TICKS - 1 + Object.values(o.during.gateway)[0].length;
    const tests = Object.entries(o.rollbacks).map(([service, r]) => ({ service, end: (end += r.after.gateway.latency_ms.length) }));
    return [o.id, { calls: doc.calls, culprit: o.truth.service, decoy: o.truth.decoy, series, tests }];
  }));
}

// --- Sherlog's demo store -------------------------------------------------------------------------------------

/** Every demo outage rolled back at every service, through the app's own replay. */
export async function demoRecords() {
  const rows = [];
  for (const [k, { hour, root }] of DEMO.outages.entries()) {
    for (const service of SERVICES) {
      const at = hour * HOUR_SECONDS + HOUR_SECONDS / 2;
      rows.push({ case_id: `demo-${k + 1}`, rolled_back: service, root, stopped: service === root, ...(await verdict(verifyDemoFix(at, service))) });
    }
  }
  return rows;
}

// --- writing ----------------------------------------------------------------------------------------------------

const write = (name, rows) => writeFileSync(new URL(`./records/${name}`, import.meta.url), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');

async function main([lateDir, labDir]) {
  if (lateDir) {
    for (const [name, data] of [[RE2_FIXTURE, re2Fixture(lateDir)], [LAB_FIXTURE, labFixture(labDir)]]) {
      const packed = gzipSync(JSON.stringify(data), { level: 9 });
      writeFileSync(new URL(`./fixtures/${name}`, import.meta.url), packed);
      console.log(`${name}: ${Object.keys(data).length} cases, ${packed.length} bytes`);
    }
  }
  write('fixcheck-re2.jsonl', await re2Rows());
  write('fixcheck-lab.jsonl', await labRecords());
  write('fixcheck-demo.jsonl', await demoRecords());
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv.length === 3) throw new Error('usage: fixcheck.mjs [RE2_LATE_DOCS_DIR ENGINE_RUNS_REAL_DIR]');
  await main(process.argv.slice(2));
}
