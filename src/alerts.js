// Alertmanager's webhook (version 4, or Grafana alerting's, version 1), read the same way by the alert intake
// (src/intake.js) and by scripts/push-incident.mjs --serve: the group's firing alerts, refused unless the payload is
// one of those, and the incident filed for them, titled and described from the earliest. Pure, so the two share it.
import { DEMO_LABEL, demoWorkType } from './demo.js';

export const MAX_SUMMARY_CHARS = 255; // Jira's limit
export const MAX_NOTE_CHARS = 1000;
const MAX_GROUP_KEY_CHARS = 2000;
const STATUSES = ['firing', 'resolved'];
const VERSIONS = ['4', '1']; // Alertmanager's webhook, and Grafana alerting's webhook contact point
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const refused = (message) => Object.assign(new Error(message), { status: 400 });

/** A time in unix seconds, as a person reads it: "2026-12-05 09:30:00 UTC". */
export const utc = (t) => `${new Date(t * 1000).toISOString().slice(0, 19).replace('T', ' ')} UTC`;

/** `text` on one line, cut to `max` characters with an ellipsis. */
export const clipped = (text, max) => {
  const line = String(text).replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** A webhook payload's firing alerts, the earliest first, each with `at`, its startsAt in unix seconds; none when the
    group resolved. Anything but Alertmanager's webhook (version 4) or Grafana alerting's (its webhook contact point,
    version 1, the same fields) is refused, with `status` 400: a group key, and alerts each firing or resolved with
    their labels. */
export function firingOf(payload) {
  if (!isObject(payload) || !VERSIONS.includes(payload.version) || !Array.isArray(payload.alerts) || typeof payload.groupKey !== 'string'
    || !payload.groupKey || payload.groupKey.length > MAX_GROUP_KEY_CHARS) {
    throw refused('expected an Alertmanager webhook payload (version "4", or "1" from Grafana alerting, with groupKey and alerts)');
  }
  if (!payload.alerts.every((a) => isObject(a) && STATUSES.includes(a.status) && isObject(a.labels))) {
    throw refused('each alert must be "firing" or "resolved", with its labels');
  }
  const firing = payload.alerts.filter((a) => a.status === 'firing').map((a) => ({ ...a, at: Date.parse(a.startsAt) / 1000 }));
  if (firing.some((a) => !Number.isFinite(a.at))) throw refused('a firing alert has no readable startsAt');
  return firing.sort((a, b) => a.at - b.at);
}

/** The incident's title and description from the earliest firing alert's labels and annotations. */
export function alertText(payload, alert) {
  const name = alert.labels.alertname ?? 'Alert';
  const scope = Object.entries(isObject(payload.groupLabels) ? payload.groupLabels : {}).filter(([k]) => k !== 'alertname')
    .map(([k, v]) => `${k}=${v}`).join(', ');
  const said = alert.annotations?.summary ?? payload.commonAnnotations?.summary ?? scope;
  const labels = Object.entries(alert.labels).map(([k, v]) => `${k}=${v}`).join(', ');
  return {
    summary: clipped(said ? `${name}: ${said}` : name, MAX_SUMMARY_CHARS),
    lines: [`${name} firing since ${utc(alert.at)} (Alertmanager${typeof payload.externalURL === 'string' ? ` ${payload.externalURL}` : ''}).`,
      alert.annotations?.description && clipped(alert.annotations.description, MAX_NOTE_CHARS), labels && clipped(`Labels: ${labels}`, MAX_NOTE_CHARS)],
  };
}

/** As the app picks a demo incident's type (src/demo.js), without its demo label: an Incident, else a Task (or the
    nearest plain work type) labelled incident. */
export function incidentType(types, skipIncident) {
  const pick = demoWorkType(types, { skipIncident });
  return pick && { type: pick.type, labels: pick.labels.filter((l) => l !== DEMO_LABEL) };
}

/** A description of plain paragraphs, one per line given; empty lines are left out. */
export const adf = (lines) => ({ type: 'doc', version: 1,
  content: lines.filter(Boolean).map((text) => ({ type: 'paragraph', content: [{ type: 'text', text }] })) });
