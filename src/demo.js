// Demos run on Sherlog's own systems: the recorded sample, the lab's drills, Moriarty, and the demo store. They never
// run on a real incident, so its record stays the team's; "Create a demo incident" files a practice one for them.
import { pickWorkType } from './rollback.js';
import { isIncident } from './settings.js';

export const DEMO_LABEL = 'sherlog-demo';
export const DEMO_SUMMARY = '[Demo] Shoppers see slow pages and failed orders';
const DEMO_NOTE = "Practice incident filed by Sherlog: the outage is in Sherlog's demo shop, not your systems. Delete it when you are done.";
const DEMO_KINDS = new Set(['sample', 'drill', 'moriarty']);
const PROJECT_KEY = /^[A-Z][A-Z0-9_]+$/;

/** Whether a run is a demo: it runs on Sherlog's own systems, or reads Sherlog's demo store. */
export const isDemoRun = (request) => DEMO_KINDS.has(request?.kind) || request?.demoStore === true;

/** A practice incident Sherlog filed ("Create a demo incident"): its outage is the demo store's. */
export const isPractice = (fields) => (fields?.labels || []).includes(DEMO_LABEL);

/** A real incident: an Incident, or labelled incident, and not a practice one Sherlog filed. */
export function isRealIncident(fields) {
  return isIncident(fields) && !isPractice(fields);
}

export const isProjectKey = (key) => PROJECT_KEY.test(String(key || ''));

/** The practice incident's work type and labels: an Incident where the project has one, else a Task (or the nearest
    plain work item) labelled incident. `skipIncident` is for the retry when an Incident's own required fields refused it. */
export function demoWorkType(types, { skipIncident = false } = {}) {
  const isIncidentType = (t) => /incident/i.test(t.name);
  const incident = skipIncident ? null : (types || []).find((t) => !t.subtask && isIncidentType(t));
  if (incident) return { type: incident, labels: [DEMO_LABEL] };
  const plain = pickWorkType((types || []).filter((t) => !isIncidentType(t)), { skipChange: true });
  return plain && { type: plain, labels: ['incident', DEMO_LABEL] };
}

/** The new work item's fields, as Jira's create API takes them. */
export function demoFields(project, { type, labels }) {
  return {
    project: { key: project }, issuetype: { id: type.id }, summary: DEMO_SUMMARY, labels,
    description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: DEMO_NOTE }] }] },
  };
}
