// When a new incident started, for the run nobody gave a time to: the store's own earliest firing alert (Prometheus
// GET /api/v1/alerts, read with the same approved store and token), else the moment the incident was created.
// An alert's `activeAt` is when its condition first held, so it is taken as the start with no guard. The creation
// time comes after the outage began, by an unknown amount. The 10 minutes read end at it and the first 5 set what
// normal is, so an outage begun up to 5 minutes before the incident was filed leaves that baseline clean. An onset
// guard (keeping the last minutes out of the baseline) would rescue a filing 5-7 minutes late, but costs 11.5 points
// by the graph rule when the start is right (RE2, 252 outages, no AI: 82.9% -> 71.4%), and how late teams file is
// unmeasured, so it is off (0): the panel asks for the real start instead. The engine keeps the guard for when it is.

export const LOOK_BACK_SECONDS = 2 * 60 * 60; // an alert active longer than this before the incident is not its start
export const ONSET_GUARD_TICKS = 0; // ticks of 5 s kept out of the baseline for a creation-time start: none, see above
const HEALTHY_MINUTES = 5; // Sherlog reads 10 minutes; the first 5 set what normal looks like
const TICKS_PER_MINUTE = 12;
const MAX_ALERT_NAME_CHARS = 100;

const NO_OUTAGE = ['none', 'info']; // severities that page nobody

/** The earliest of `alerts` (a /api/v1/alerts answer's data.alerts) firing since the look-back before `created` (unix
    seconds): {name, at}, or null. Severity "none" marks an alert that always fires (kube-prometheus's Watchdog), and
    "info" one that pages nobody (its CPUThrottlingHigh, on some pod for hours): neither is when an outage began. */
export function earliestAlert(alerts, created) {
  const firing = alerts
    .filter((a) => a?.state === 'firing' && !NO_OUTAGE.includes(a.labels?.severity))
    .map((a) => ({ name: String(a.labels?.alertname || 'unnamed').slice(0, MAX_ALERT_NAME_CHARS), at: Date.parse(a.activeAt) / 1000 }))
    .filter((a) => a.at >= created - LOOK_BACK_SECONDS && a.at <= created) // an unreadable activeAt is NaN: left out
    .sort((a, b) => a.at - b.at);
  return firing[0] ?? null;
}

/** Where a new incident's run starts: {source: 'alert', alert, at, guard: 0} or {source: 'created', at: created,
    guard, why: 'none' | 'unreadable'}. `get(url)` is the store's GET; a store without the alerts API falls back. */
export async function onsetOf(url, created, get) {
  let why = 'none';
  try {
    const answer = await get(`${url}/api/v1/alerts`);
    if (answer?.status !== 'success' || !Array.isArray(answer.data?.alerts)) throw new Error('not a /api/v1/alerts answer');
    const alert = earliestAlert(answer.data.alerts, created);
    if (alert) return { source: 'alert', alert: alert.name, at: alert.at, guard: 0 };
  } catch (err) {
    console.log('sherlog alerts not read, so the start is the creation time', err?.message ?? err);
    why = 'unreadable';
  }
  return fromCreation(created, why);
}

/** The start taken from the moment the incident was created, and why: 'none', 'unreadable', or 'datadog' (whose
    monitors Sherlog does not read). */
export const fromCreation = (created, why) => ({ source: 'created', at: created, guard: ONSET_GUARD_TICKS, why });

export const clockTime = (t) => `${new Date(t * 1000).toISOString().slice(11, 16)} UTC`;

/** Where the run's start came from, for the panel and the comment; null for a run given its time. */
export function onsetLine(onset) {
  if (!onset) return null;
  if (onset.source === 'alert') return `Start taken from your alert ${onset.alert}, active since ${clockTime(onset.at)}.`;
  const why = onset.why === 'unreadable' ? "Your store's alerts could not be read"
    : onset.why === 'datadog' ? "Datadog's monitors are not read" : 'No alert was firing in your store';
  const normal = HEALTHY_MINUTES - onset.guard / TICKS_PER_MINUTE;
  const read = `${why}, so Sherlog read the 10 minutes before the incident was created (${clockTime(onset.at)})`;
  if (onset.guard) return `${read} and judged normal by their first ${normal} minutes only, in case the outage began earlier.`;
  return `${read}, taking the first ${normal} as normal. If the outage began more than ${normal} minutes before that, `
    + 'investigate again with the time it started.';
}
