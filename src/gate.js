// The optional resolve gate (a Jira workflow validator an admin adds to the resolve transition): an incident Sherlog
// answered from monitoring stays open until Sherlog's fix check shows the outage stopped, or a person signs off with a
// reason. Everywhere else the transition goes through, and by default also whenever Sherlog cannot be read, so an
// outage ticket is never trapped by the tool meant to help close it. A Jira admin can make it stricter in settings
// (gateMode). Plain values only, so the panel can share it.
import { rolledBackOf } from './rollback.js';

export const MIN_REASON = 10;
const MAX_REASON = 500;
const PASS = { result: true };
const UNREADABLE = { result: false, errorMessage: 'Sherlog could not read its record of this work item just now, and your '
  + 'Jira admin set its resolve gate to fail closed, so it stays open. Try again in a minute. If it keeps happening, a '
  + 'Jira admin can turn off "fail closed" in Sherlog settings.' };
const SAME_PERSON = { result: false, errorMessage: 'This incident was signed off without Sherlog\'s fix check, and your Jira '
  + 'admin requires someone other than the person who signed off to resolve it. Ask a teammate to resolve it.' };
const SIGNER_UNKNOWN = { result: false, errorMessage: 'Sherlog cannot tell who signed off on this incident: Jira has no '
  + 'comment recording it. Your Jira admin requires someone other than the person who signed off to resolve it, so it '
  + 'stays open until Sherlog\'s fix check clears it, or a Jira admin turns off separation of duties in Sherlog settings.' };

export const signoffKey = (issueKey) => `signoff:${issueKey}`;
/** Where the validator keeps the run (its requestId) it last refused to resolve this work item on. */
export const gateRefusedKey = (issueKey) => `gate-refused:${issueKey}`;
/** The gate's last decision kept in the incident's record, so the same one is not kept again. */
export const gateNotedKey = (issueKey) => `gate-noted:${issueKey}`;

/** The gate's stricter mode, from the settings a Jira admin keeps (src/settings.js), each part off unless turned on:
    `failsClosed`, refuse when Sherlog's records cannot be read; `separate`, a sign-off counts only when someone else
    resolves the incident. */
export const gateMode = (kept) => ({ failsClosed: kept?.gateFailsClosed === true, separate: kept?.gateSeparateDuties === true });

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

/** The answer to a sign-off under separation of duties: `duties` holds who signed off (by Jira's record of the
    sign-off's comment, null when Jira has none) and who is resolving, as Jira account IDs. */
function separated({ signer, resolver }) {
  if (!signer) return SIGNER_UNKNOWN;
  return resolver && resolver !== signer ? PASS : SAME_PERSON;
}

/** The validator's answer from the stored run and any sign-off: {result}, and the words Jira shows when it refuses.
    `duties` is null unless the admin turned on separation of duties (see `separated`). */
export function gateDecision(run, signoff, duties = null) {
  if (!needsFixCheck(run)) return PASS;
  if (signedOff(run, signoff)) return duties ? separated(duties) : PASS;
  const service = run.verdict.answer;
  if (run.feedback?.right === false && !run.rollbackKey) { // the panel offers no rollback of an answer the team says is wrong
    return { result: false, errorMessage: `Your team marked Sherlog's answer, ${service}, as wrong, so there is no fix of it to `
      + 'check. In the Sherlog panel on this incident, choose Resolve without the fix check and say what fixed it.' };
  }
  const found = !run.fixCheck ? `Sherlog named ${service} as the root cause and has not seen a fix work yet`
    : run.fixCheck.partly ? `After the rollback of ${rolledBackOf(run)}, Sherlog's fix check found the outage's symptoms stopped `
      + 'but other readings still abnormal, so it has not verified the fix'
      : `Sherlog's fix check found the outage still going after the rollback of ${rolledBackOf(run)}`;
  const next = run.fixCheck ? 'click Check again' : run.rollbackKey ? 'click Verify the fix' : 'request the rollback, then Verify the fix';
  return { result: false, errorMessage: `${found}. In the Sherlog panel on this incident, ${next}, or choose Resolve without the fix check and give a reason.` };
}

/** The gate as Jira calls it, reading app storage through `readRun` and `readSignoff`, the admin's settings through
    `readMode`, and who signed off through `readSigner` (asked only under separation of duties, for a sign-off that
    counts on this run), to compare with `resolver`, the person resolving. A failure to read lets the transition
    through, and is logged, unless the admin set the gate to fail closed. Settings it cannot read are the defaults:
    it cannot know it was asked to fail closed.
    @param {() => Promise<any>} readRun @param {() => Promise<any>} readSignoff
    @param {{ readMode?: () => Promise<any>, readSigner?: (signoff: any) => Promise<string | null>, resolver?: string }} [options] */
export async function checkResolve(readRun, readSignoff, { readMode, readSigner, resolver } = {}) {
  let kept = null;
  try {
    kept = await readMode?.();
  } catch (err) {
    console.error('sherlog resolve gate could not read its settings, so it fails open', err);
  }
  const mode = gateMode(kept);
  try {
    const run = await readRun();
    if (!needsFixCheck(run)) return PASS;
    const signoff = await readSignoff();
    const duties = mode.separate && signedOff(run, signoff) ? { signer: await readSigner(signoff), resolver } : null;
    return gateDecision(run, signoff, duties);
  } catch (err) {
    console.error(`sherlog resolve gate ${mode.failsClosed ? 'kept the work item open' : 'let the transition through'} after an error`, err);
    return mode.failsClosed ? UNREADABLE : PASS;
  }
}
