// What a run keeps of the telemetry itself, beyond the verdict's words. Exactly this, and nothing else of it:
//   firstLook: how the no-AI ranking was made, and for its top 3 services at most, the name of each one's most
//              abnormal metric with two numbers: its healthy level and its level when the alarm fired;
//   reading:   for the root cause's most abnormal metric only, its healthy level and 24 points, each the mean of
//              25 s of the incident's 10 minutes; and after a fix check on the team's own store, the same metric's
//              24 points for the 10 minutes read then.
// Every number is rounded to 3 significant digits. No raw sample, no log line, no other metric or service: the 120
// readings behind an outline cannot be rebuilt from it. Plain values only, so this is tested without Forge.
import { graphRanking } from './engine/checks.js';
import { WINDOW_TICKS, zscoreRanking } from './engine/incident.js';
import { fmean } from './engine/pynum.js';
import { EVIDENCE_Z } from './engine/tools.js';

const FIRST_LOOK_SHOWN = 3;
export const OUTLINE_POINTS = 24;
const TICKS_PER_POINT = WINDOW_TICKS / OUTLINE_POINTS;
const SIGNIFICANT_DIGITS = 3;

const rounded = (x) => Number(x.toPrecision(SIGNIFICANT_DIGITS));
const healthy = (inc, service, metric) => rounded(inc.stats.get(`${service}|${metric}`)[0]);

/** The no-AI ranking, known the moment the telemetry is read: by the engine's graph ranking when the services call
    each other, else by z-score. The first suspect always, then only services that are themselves abnormal. */
export function firstLookOf(inc) {
  const hasGraph = Object.values(inc.callees).some((callees) => callees.length > 0);
  const ranked = hasGraph ? graphRanking(inc) : zscoreRanking(inc);
  const shown = ranked.filter((service, i) => i === 0 || inc.worst(service)[1] >= EVIDENCE_Z).slice(0, FIRST_LOOK_SHOWN);
  return {
    by: hasGraph ? 'graph' : 'zscore',
    suspects: shown.map((service) => {
      const [metric] = inc.worst(service);
      return { service, metric, normal: healthy(inc, service, metric), now: rounded(inc.series[service][metric][inc.now]) };
    }),
  };
}

/** 10 minutes of one reading as 24 points, each the mean of 25 s: its shape, not its samples. */
export function outlineOf(values) {
  return Array.from({ length: OUTLINE_POINTS }, (_, i) => rounded(fmean(values.slice(i * TICKS_PER_POINT, (i + 1) * TICKS_PER_POINT))));
}

/** The root cause's most abnormal metric over the incident's 10 minutes, for the chart; null without a root cause. */
export function readingOf(inc, service) {
  if (!service || !inc.services.includes(service)) return null;
  const [metric] = inc.worst(service);
  return { service, metric, normal: healthy(inc, service, metric), before: outlineOf(inc.series[service][metric]) };
}

/** The same reading in another 10 minutes (after the rollback); null when there is none, or it is no longer reported. */
export function outlineAfter(inc, reading) {
  const values = reading ? inc.series[reading.service]?.[reading.metric] : null;
  return values ? outlineOf(values) : null;
}

/** The charted reading with its outline after the rollback, or with none when this fix check got none: an outline
    from an earlier check never stays beside a later one. */
export function withAfter({ service, metric, normal, before }, after) {
  return { service, metric, normal, before, ...(after ? { after } : {}) };
}
