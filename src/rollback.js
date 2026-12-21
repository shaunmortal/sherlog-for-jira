// Closing the loop: after a verified answer, a person can ask for the rollback through their own change process.
// Sherlog files the request, linked to the incident, with the evidence; it changes nothing in anyone's systems.

// the lab already rolled its answer back for real; the sample is a recorded shop, nothing of the team's to roll back
const NOT_THEIRS = new Set(['drill', 'moriarty', 'sample']);

/** How many readings are written down, before the rollback, as what fixed will look like: the most abnormal ones
    (src/run.js expectedOf). A person approving a rollback reads a short list; the fix check still judges every reading. */
export const EXPECTED_KEPT = 8;

/** Whether this run's answer can be proposed for a rollback: a finished, verified answer from telemetry, once. */
export function canRequestRollback(run) {
  return run?.phase === 'done' && !!run.verdict?.answer && !NOT_THEIRS.has(run.kind) && !run.rollbackKey;
}

/** The work type to file it as: a Change where the project has one, else a Task, else any work item but a sub-task.
    `skipChange` is for the retry when a Change's required fields refused a plain request. */
export function pickWorkType(types, { skipChange = false } = {}) {
  const usable = (types || []).filter((t) => !t.subtask);
  const change = skipChange ? null : usable.find((t) => /\bchange\b/i.test(t.name));
  const fallback = usable.find((t) => /^task$/i.test(t.name)) || usable.find((t) => !/\bchange\b/i.test(t.name));
  return change || fallback || null;
}

// --- the loop closes itself: when the filed request is moved to a done status, the fix is checked with nobody asking.
// What Jira's avi:jira:updated:issue event carries is read here; src/triggers.js (onIssueUpdated) acts on it.

/** Where the way back from a filed request to its incident is kept: `rollback:INC-9` holds {issueKey, checked}. */
export const rollbackRecordKey = (changeKey) => `rollback:${changeKey}`;

// ponytail: told by name, in English. Jira Service Management's change workflow ends in Completed, and also in
// Declined and Canceled, which Jira puts in the same done category. A team's own word for "not carried out" is not
// caught, and the check then says only what the monitoring shows; a per-site list of statuses if teams need one.
const NOT_CARRIED_OUT = /declin|cancel|reject|won[’']?t|abandon|withdraw|duplicate/i;

/** Whether a status's or a transition's name says the work was not carried out: declined, cancelled, rejected, won't
    do, abandoned, withdrawn or a duplicate. The resolve gate leaves such transitions alone (src/gate-setup.js). */
export const notCarriedOut = (name) => NOT_CARRIED_OUT.test(String(name));

/** Whether a status says the work was carried out: in Jira's `done` category (every workflow's finished statuses,
    whatever they are named), and not named as declined or cancelled. */
export const isDoneStatus = (status) => status?.statusCategory?.key === 'done' && !notCarriedOut(status.name);

const changeOf = (event, field) => (event?.changelog?.items || []).find((item) => (item.fieldId ?? item.field) === field) ?? null;
// an item's label is its own `toString` field, which every object otherwise inherits as a function
const labelOf = (item) => (item && Object.hasOwn(item, 'toString') ? String(item.toString ?? '') : '');

/** Whether the update moved the work item to a done status: true or false, or null when the status changed but the
    event does not carry the new status's category (Jira is then asked). The statuses of a change come in
    `associatedStatuses`, as a list or wrapped in an object of the same name, and the issue's own in its fields.
    A request declined or cancelled is not one carried out: by the status's name, or the resolution set with it. */
export function movedToDone(event) {
  const change = changeOf(event, 'status');
  if (!change) return false;
  if (NOT_CARRIED_OUT.test(`${labelOf(change)} ${labelOf(changeOf(event, 'resolution'))}`)) return false;
  const named = event.associatedStatuses?.associatedStatuses ?? event.associatedStatuses;
  const statuses = [...(Array.isArray(named) ? named : []), event.issue?.fields?.status];
  const now = statuses.find((status) => status && String(status.id) === String(change.to));
  return now?.statusCategory?.key ? isDoneStatus(now) : null;
}

/** What tells one status change from the same event delivered again: the changelog's id, else the time of the
    update, else the status moved to. */
export function moveId(event) {
  return String(event?.changelog?.id ?? event?.issue?.fields?.updated ?? changeOf(event, 'status')?.to ?? '');
}

// the summary a request was filed with: "Roll back checkout: root cause of INC-4 (Sherlog)"
const FILED_FOR = /: root cause of ([A-Z][A-Z0-9_]+-\d+) \(Sherlog\)$/;

/** For a request filed before its record was kept: the incident its summary names. A hint only, since anyone can
    write a summary: the incident's own run must name the request back before anything is checked. */
export const incidentInSummary = (summary) => FILED_FOR.exec(String(summary ?? ''))?.[1] ?? null;
