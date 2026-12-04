// The optional resolve gate (a Jira workflow validator an admin adds to the resolve transition): an incident Sherlog
// answered from monitoring stays open until Sherlog's fix check shows the outage stopped, or a person signs off with a
// reason. Everywhere else, and whenever Sherlog cannot be read, the transition goes through: an outage ticket is never
// trapped by the tool meant to help close it. Plain values only, so the panel can share it.

export const MIN_REASON = 10;
const MAX_REASON = 500;
const PASS = { result: true };

export const signoffKey = (issueKey) => `signoff:${issueKey}`;

/** Whether resolving waits on Sherlog's fix check: a finished answer from monitoring whose fix has not cleared.
    A handover names no fix to check, and the other kinds have no monitoring to read again. */
export function needsFixCheck(run) {
  return run?.kind === 'monitoring' && run.phase === 'done' && !!run.verdict?.answer && !run.fixCheck?.cleared;
}

/** A sign-off counts only for the run it was given on: a new verdict needs its own. */
export const signedOff = (run, signoff) => !!run && !!signoff && signoff.requestId === run.requestId;

/** The reason as kept, or null when it is too short to say why. */
export function cleanReason(text) {
  const reason = typeof text === 'string' ? text.trim() : '';
  return reason.length >= MIN_REASON ? reason.slice(0, MAX_REASON) : null;
}

/** The validator's answer from the stored run and any sign-off: {result}, and the words Jira shows when it refuses. */
export function gateDecision(run, signoff) {
  if (!needsFixCheck(run) || signedOff(run, signoff)) return PASS;
  const service = run.verdict.answer;
  if (run.feedback?.right === false && !run.rollbackKey) { // the panel offers no rollback of an answer the team says is wrong
    return { result: false, errorMessage: `Your team marked Sherlog's answer, ${service}, as wrong, so there is no fix of it to `
      + 'check. In the Sherlog panel on this incident, choose Resolve without the fix check and say what fixed it.' };
  }
  const found = run.fixCheck ? `Sherlog's fix check found the outage still going after the rollback of ${service}`
    : `Sherlog named ${service} as the root cause and has not seen a fix work yet`;
  const next = run.fixCheck ? 'click Check again' : run.rollbackKey ? 'click Verify the fix' : 'request the rollback, then Verify the fix';
  return { result: false, errorMessage: `${found}. In the Sherlog panel on this incident, ${next}, or choose Resolve without the fix check and give a reason.` };
}

/** The gate as Jira calls it, reading app storage through `readRun` and `readSignoff`. A failure to read lets the
    transition through, and is logged. */
export async function checkResolve(readRun, readSignoff) {
  try {
    const run = await readRun();
    return needsFixCheck(run) ? gateDecision(run, await readSignoff()) : PASS;
  } catch (err) {
    console.error('sherlog resolve gate let the transition through after an error', err);
    return PASS;
  }
}
