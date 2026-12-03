// Closing the loop: after a verified answer, a person can ask for the rollback through their own change process.
// Sherlog files the request, linked to the incident, with the evidence; it changes nothing in anyone's systems.

// the lab already rolled its answer back for real; the sample is a recorded shop, nothing of the team's to roll back
const NOT_THEIRS = new Set(['drill', 'moriarty', 'sample']);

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
