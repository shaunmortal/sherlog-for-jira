// What Sherlog does by itself, on Jira's events: a new incident investigated from monitoring, an attached
// sherlog-incident/1 file investigated, and the fix checked when the rollback request is moved to a done status or,
// for an incident investigated from a file, when the 10 minutes after the rollback are attached.
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { SherlogError } from './sherlog.js';
import { FORMAT, cloudIdOf, maybeTelemetry, saysWindow } from './auto.js';
import { changeOf, incidentInSummary, isDoneStatus, moveId, movedToDone, rollbackRecordKey } from './rollback.js';
import { isRealIncident } from './demo.js';
import { start } from './start.js';
import { verifyAttachedFix, verifyFix } from './fix-check.js';
import { SOURCE_KEY, json, oneLine, postInternal, readAttachment, readRun, typeAndLabels } from './shared.js';

/** Whether a work item is in a done status now, asked as the app (src/rollback.js isDoneStatus). */
export async function inDoneStatus(issueKey) {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=status`, { headers: json });
  if (!res.ok) throw new Error(`Jira answered ${res.status} for ${issueKey}.`);
  return isDoneStatus((await res.json()).fields?.status);
}

/** Automatic: when the rollback request Sherlog filed is moved to a done status, the fix is checked as "Verify the
    fix" does, with nobody asking: the result is kept on the incident's run, said on the incident and on the request,
    and indexed for JQL. Any other update is left alone without reading anything, and a work item Sherlog did not
    file after one storage read (two when its summary looks like a request's); the same move delivered again is
    skipped; nothing is thrown. A check that could not run is said on the incident, so nobody waits on it. A work item
    whose type or labels changed is investigated as a new incident would be, if it is one now (onIncident). */
export async function onIssueUpdated(event, context) {
  // a run that could not start is logged: the same update's fix check below still runs
  if (changeOf(event, 'issuetype') || changeOf(event, 'labels')) {
    await onIncident(event, context).catch((err) => console.error('sherlog automatic monitoring run not started', err));
  }
  const changeKey = event?.issue?.key;
  try {
    const done = changeKey ? movedToDone(event) : false;
    if (done === false) return; // not a status change, or not to a done status: the usual update
    const record = await kvs.get(rollbackRecordKey(changeKey));
    const move = moveId(event);
    if (record?.checked === move) return; // the same move, delivered again
    // a request filed before the record was kept is found through the summary Sherlog gave it
    const issueKey = record?.issueKey ?? incidentInSummary(event.issue.fields?.summary);
    if (!issueKey) return;
    const run = await readRun(issueKey);
    // the incident's own run must name this request, and a fix already seen to work needs no second check; an
    // incident investigated from a file is checked from the file of the 10 minutes after (onAttachmentEvent)
    if (run?.rollbackKey !== changeKey || run.fixCheck?.cleared || run.kind === 'upload') return;
    // the event left the new status's category out: ask Jira once
    if (done === null && !(await inDoneStatus(changeKey))) return;
    // the move is claimed in one storage step that hands back the record it replaced: of two deliveries in the same
    // instant, the one that replaced a record already marked with this move stands down
    const replaced = await kvs.set(rollbackRecordKey(changeKey), { issueKey, checked: move },
      { keyPolicy: 'OVERRIDE', returnValue: 'PREVIOUS' });
    if (replaced?.value?.checked === move) return;
    const found = /** @type {{ error?: string, fixCheck?: { cleared: boolean } }} */ (await verifyFix(issueKey, changeKey).catch((err) => {
      console.error('sherlog automatic fix check failed', issueKey, changeKey, err instanceof SherlogError ? err.message : err);
      return { error: err instanceof SherlogError ? err.message : 'The fix could not be checked.' };
    }));
    console.log('sherlog automatic fix check', issueKey, changeKey, found.error || (found.fixCheck.cleared ? 'cleared' : 'not cleared'));
    // the move is marked as checked above, so this is said once, however often the event comes
    if (found.error) {
      await postInternal(issueKey, oneLine(`Sherlog tried to check the fix by itself when ${changeKey} was resolved, and could not: `
        + `${found.error} Click Verify the fix in the Sherlog panel on this incident to check it.`));
    }
  } catch (err) {
    console.error('sherlog automatic fix check failed', changeKey, err instanceof SherlogError ? err.message : err);
  }
}

/** Automatic: a sherlog-incident/1 file attached to an issue (when it is created, in a comment, or later) starts an
    investigation as if someone had pressed Investigate, and one of the 10 minutes after a rollback (src/auto.js) checks
    the fix. Other files, and issues already being worked on, are left alone. */
export async function onAttachmentEvent(event, context) {
  const attachment = event?.attachment;
  if (!maybeTelemetry(attachment)) return;
  let doc;
  try {
    doc = await readAttachment(attachment.id);
  } catch {
    return;
  }
  if (doc?.format !== FORMAT) return;
  try {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${attachment.issueId}?fields=summary`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`Jira answered ${res.status}`);
    const { key } = await res.json();
    if (saysWindow(doc)) return await checkFixFrom(key, attachment, doc);
    const state = await start(key, cloudIdOf(context), { kind: 'upload', attachmentId: String(attachment.id) }, 'automation');
    console.log('sherlog automatic run', key, state.refused || state.phase);
  } catch (err) {
    console.error('sherlog automatic run not started', err);
  }
}

/** The fix checked from an after-window file attached to `key`: kept and said as any fix check is, or, when the file
    cannot be checked, the reason said on `key`, where it was attached. Nothing is thrown. */
async function checkFixFrom(key, attachment, doc) {
  const found = /** @type {{ error?: string, repeat?: boolean, fixCheck?: { cleared: boolean } }} */ (
    await verifyAttachedFix(key, String(attachment.id), doc).catch((err) => {
      console.error('sherlog fix check from a file failed', key, err instanceof SherlogError ? err.message : err);
      return { error: err instanceof SherlogError ? err.message : 'The fix could not be checked.' };
    }));
  if (found.repeat) return;
  console.log('sherlog fix check from a file', key, found.error || (found.fixCheck.cleared ? 'cleared' : 'not cleared'));
  if (!found.error) return;
  await postInternal(key, oneLine(`Sherlog could not check the fix from ${attachment.fileName}: ${found.error}`))
    .catch((err) => console.error('sherlog fix refusal not said', key, err));
}

/** Automatic: a new incident on a site with its monitoring connected is investigated from the store at once, before
    anyone opens it. Other work items, demo incidents (they start their own run), and sites without a store or with
    automatic runs off, are left alone. */
export const onIssueCreated = (event, context) => onIncident(event, context);

/** A new incident, or a work item made one later (its type changed to Incident, or the label `incident` added),
    investigated from the store unless it already has a run: a label added again starts nothing twice. A start the
    site's share refuses is said on the incident, so nobody waits for a verdict that will not come. */
async function onIncident(event, context) {
  const kept = await kvs.get(SOURCE_KEY);
  const key = event?.issue?.key;
  if (!kept?.url || kept.auto === false || !key) return;
  let fields = event.issue.fields;
  if (!fields?.issuetype || !fields.labels) { // the event can leave the type or the labels out: ask Jira once
    try {
      fields = { ...fields, ...(await typeAndLabels(key)) };
    } catch (err) {
      console.error('sherlog could not read the new work item', key, err.message);
    }
  }
  if (!isRealIncident(fields) || (await readRun(key))) return;
  try {
    const state = await start(key, cloudIdOf(context), { kind: 'monitoring', end: Date.now() / 1000 }, 'automation');
    console.log('sherlog automatic monitoring run', key, state.refused || state.phase);
    // refused with no run behind it: the site's share of runs is used up
    if (state.refused && !state.requestId) {
      await postInternal(key, oneLine(`Sherlog did not investigate this incident by itself: ${state.refused} `
        + 'Then click Investigate from monitoring in the Sherlog panel on this incident.'))
        .catch((err) => console.error('sherlog refusal not said', key, err));
    }
  } catch (err) {
    console.error('sherlog automatic monitoring run not started', err);
  }
}
