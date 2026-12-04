// When a new incident started, for the run nobody gave a time to: the store's own earliest firing alert (Prometheus
// GET /api/v1/alerts, read with the same approved store and token), else the moment the incident was created.
// An alert's `activeAt` is when its condition first held, so it is taken as the start with no guard. The creation
// time comes after the outage began, by an unknown amount, so the 2 minutes before the end of the healthy baseline
// are kept out of it (the onset guard). Measured on RE2 (252 outages, no AI): a start stated 60 s late scores 61.1%
// by the graph rule and 28.2% by z-score; with the guard, 83.7% and 78.2%.

export const LOOK_BACK_SECONDS = 2 * 60 * 60; // an alert active longer than this before the incident is not its start
export const ONSET_GUARD_TICKS = 24; // 2 minutes of 5 s readings
const HEALTHY_MINUTES = 5; // Sherlog reads 10 minutes; the first 5 set what normal looks like
const TICKS_PER_MINUTE = 12;
const MAX_ALERT_NAME_CHARS = 100;

/** The earliest of `alerts` (a /api/v1/alerts answer's data.alerts) firing since the look-back before `created` (unix
    seconds): {name, at}, or null. Severity "none" marks an alert that always fires (kube-prometheus's Watchdog). */
export function earliestAlert(alerts, created) {
  const firing = alerts
    .filter((a) => a?.state === 'firing' && a.labels?.severity !== 'none')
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
  return { source: 'created', at: created, guard: ONSET_GUARD_TICKS, why };
}

const clockTime = (t) => `${new Date(t * 1000).toISOString().slice(11, 16)} UTC`;

/** Where the run's start came from, for the panel and the comment; null for a run given its time. */
export function onsetLine(onset) {
  if (!onset) return null;
  if (onset.source === 'alert') return `Start taken from your alert ${onset.alert}, active since ${clockTime(onset.at)}.`;
  const why = onset.why === 'unreadable' ? "Your store's alerts could not be read" : 'No alert was firing in your store';
  const normal = HEALTHY_MINUTES - onset.guard / TICKS_PER_MINUTE;
  return `${why}, so Sherlog read the 10 minutes before the incident was created (${clockTime(onset.at)}) and judged `
    + `normal by their first ${normal} minutes only, in case the outage began earlier.`;
}
