// "Nothing stands out": a third outcome beside an answer and a hand-over, for an alarm whose readings look like a
// quiet window's rather than an outage's. Plain code on the telemetry alone, decided before Claude is asked, so it
// costs no model call. A run it stops names no root cause and keeps the first look. Off unless a Jira admin turns it
// on (src/settings.js): with each outage's start stated exactly it is precise, but a start stated even 30 s late puts
// the outage into the healthy minutes, every reading then looks weaker, and it stops real outages wholesale.
//
// The rule: the first look's strongest reading is under WEAK_Z standard deviations above its healthy level, or under
// CALM_Z with no service's latency or error rate abnormal in the last minute read (a busy CPU or a growing heap that
// slows nobody down).
//
// How it was chosen, so it does not fit its test (eval/nothing-stands-out.mjs):
// 1. Design data only: the frozen sample's 60 quiet RE2 windows and the same 60 outages with their cause hidden
//    (eval/records/controls-ai.jsonl, what Claude did with them), and those 60 real outages (re2-app-path.jsonl).
//    Signals the app computes from the telemetry alone, thresholds picked there and rounded, then frozen.
// 2. Held out, checked once with the rule frozen: the other 192 cases of each set, quiet windows, hidden-cause and real
//    outages, as the app reads them (eval/records/nothing-stands-out-*.jsonl, all 252 with the design 60 marked;
//    eval/score.mjs scores them).
// No input from the verdict: on the design data, answering only at 0.85 or more would have let through about half the
// services Claude named on quiet windows and hidden causes, and cost right answers (docs/ACCURACY.md, "When there
// is nothing to find").
import { stillAbnormal } from './engine/checks.js';

export const WEAK_Z = 10;
export const CALM_Z = 30;
export const REQUESTS = ['latency_ms', 'error_rate']; // a service's request readings: what its callers feel
// what the rule did, as its records give (a test keeps these equal): on the recordings held out when it was set, of
// the quiet windows whose alarm fired, how many it stopped, and of the real outages, how many it stopped wrongly; and
// of all 252 outages read with their start stated a minute late, how many of those whose alarm fired it stopped
export const MEASURED = { quiet: { stopped: 134, of: 148 }, real: { stopped: 11, of: 192 }, late: { seconds: 60, stopped: 188, of: 240 } };

/** The service, metric and window z-score of the first look's strongest reading (the first of equals). */
function strongestOf(inc) {
  let best = null;
  for (const service of inc.services) {
    const [metric, z] = inc.worst(service); // every service reports a metric: readDoc refuses one that does not
    if (best === null || z > best.z) best = { service, metric, z };
  }
  return best;
}

/** What the rule saw: the strongest reading, and the request readings (latency, error rate) still abnormal in the
    last minute, or null when no service reports either. Null with no alarm. */
export function quietSigns(inc) {
  if (inc.alarm === null) return null;
  const measured = inc.services.some((s) => inc.measured[s].some((m) => REQUESTS.includes(m)));
  const hurt = stillAbnormal(inc, inc).filter((reading) => REQUESTS.includes(reading.split(' ')[1]));
  return { strongest: strongestOf(inc), requestsHurt: measured ? hurt : null };
}

/** Whether no service's latency or error rate is abnormal in the last minute read: the calm clause's reading, signal
    L of docs/very-likely-cap-protocol.md. False with no alarm, or when no service reports either. */
export const quietLastMinute = (inc) => quietSigns(inc)?.requestsHurt?.length === 0;

/** Whether nothing stands out: which clause held ('weak' or 'calm') and the strongest reading, its z-score to one
    decimal, as a run keeps them; null when something stands out. */
export function nothingStandsOut(inc) {
  const signs = quietSigns(inc);
  if (!signs) return null;
  const { service, metric, z } = signs.strongest;
  const why = z < WEAK_Z ? 'weak' : z < CALM_Z && signs.requestsHurt?.length === 0 ? 'calm' : null;
  return why ? { why, service, metric, z: Math.round(10 * z) / 10 } : null;
}
