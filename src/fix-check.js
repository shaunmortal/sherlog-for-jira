// The rollback request Sherlog files for a verified answer, and the fix check after the team's rollback: from the
// panel's buttons, or by itself when the request is moved to a done status (onIssueUpdated in src/triggers.js), or,
// for an incident investigated from an attached file, when the 10 minutes after the rollback are attached
// (onAttachmentEvent there).
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { verifyFileFix, verifyStoreFix } from './run.js';
import { fixLine, toRollbackAdf } from './report.js';
import { canRequestRollback, pickWorkType, rollbackRecordKey } from './rollback.js';
import { withAfter } from './evidence.js';
import { verifyDemoFix } from './demo-store.js';
import { readAfterWindow } from './auto.js';
import { graphDeployOf } from './teamwork-graph.js';
import { note } from './record.js';
import { LAG_SECONDS } from './datadog.js';
import { DEMO_STORE, NOT_CONNECTED, connectedStore, getOf, indexVerdict, json, oneLine, patchRun, postInternal, readAttachment,
  readRun, runKey } from './shared.js';

/** File a rollback request for the verified answer, as the person, in the incident's project, linked to it, naming
    the production deploy and pull request Teamwork Graph shows them on site `cloudId`, when it shows one. */
export async function requestRollback(issueKey, cloudId) {
  const run = await readRun(issueKey);
  if (run?.rollbackKey) return { key: run.rollbackKey };
  if (!canRequestRollback(run)) return { error: 'Only a finished, verified answer from telemetry can be proposed for a rollback.' };
  // several people open an incident in its first minutes, and each sees the button: the filing is claimed in one
  // storage step that hands back the claim it replaced, so one of them files the request and the others get the same one
  const claimed = await kvs.set(filingKey(issueKey), { requestId: run.requestId, at: Date.now() }, { keyPolicy: 'OVERRIDE', returnValue: 'PREVIOUS' });
  if (claimed?.value && claimed.value.requestId === run.requestId && Date.now() - claimed.value.at < FILING_MS) return filedByAnother(issueKey);
  try {
    // the other click may have kept its request, and let its claim go, between this click's read and its claim
    const filed = (await readRun(issueKey))?.rollbackKey;
    return filed ? { key: filed } : await fileRollback(issueKey, cloudId, run);
  } finally {
    await kvs.delete(filingKey(issueKey)).catch((err) => console.error('sherlog rollback claim not released', issueKey, err));
  }
}

const filingKey = (issueKey) => `rollback-filing:${issueKey}`;
const FILING_MS = 30 * 1000; // a claim left by a filing that died (a resolver has 25 s) is not one any more
const FILING_WAIT_MS = 500;
const FILING_WAITS = 16;

/** The request another person's click is filing at this moment, once it is kept on the run; else that it is under way. */
async function filedByAnother(issueKey) {
  for (let waits = 0; waits < FILING_WAITS; waits += 1) {
    await new Promise((resolve) => { setTimeout(resolve, FILING_WAIT_MS); });
    const key = (await readRun(issueKey))?.rollbackKey;
    if (key) return { key };
  }
  return { error: 'A rollback request for this incident is being filed right now. Open the incident again in a moment to see it.' };
}

async function fileRollback(issueKey, cloudId, run) {
  const user = api.asUser();
  const found = await user.requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,project`, { headers: json });
  if (!found.ok) return { error: `Jira answered ${found.status} for ${issueKey}.` };
  const { fields } = await found.json();
  const project = fields.project.key;
  const meta = await user.requestJira(route`/rest/api/3/issue/createmeta/${project}/issuetypes`, { headers: json });
  const types = meta.ok ? ((await meta.json()).issueTypes || []) : [];
  const graph = await graphDeployOf(run, cloudId, user);
  const fileAs = async (type) => user.requestJira(route`/rest/api/3/issue`, {
    method: 'POST', headers: json,
    body: JSON.stringify({ fields: { project: { key: project }, issuetype: { id: type.id },
      summary: `${run.demo ? '[Demo store] ' : ''}Roll back ${run.verdict.answer}: root cause of ${issueKey} (Sherlog)`.slice(0, 255),
      description: toRollbackAdf(run, { key: issueKey, summary: (fields.summary || '').trim() }, graph) } }),
  });
  let type = pickWorkType(types);
  if (!type) return { error: `You cannot create work items in ${project}, so the request could not be filed.` };
  let made = await fileAs(type);
  if (!made.ok && /\bchange\b/i.test(type.name)) { // a Change with required fields of its own: file it as a plain item
    type = pickWorkType(types, { skipChange: true });
    if (type) made = await fileAs(type);
  }
  if (!made.ok) return { error: `Jira refused the request (${made.status}).` };
  const { key } = await made.json();
  const linked = await user.requestJira(route`/rest/api/3/issueLink`, {
    method: 'POST', headers: json,
    body: JSON.stringify({ type: { name: 'Relates' }, inwardIssue: { key }, outwardIssue: { key: issueKey } }),
  });
  if (!linked.ok) console.error('sherlog rollback link failed', linked.status);
  await patchRun(issueKey, run.requestId, { rollbackKey: key });
  // the way back from the request to its incident, for the fix check that runs by itself when the request is done;
  // a request without it is still found through its summary (onIssueUpdated), so failing to keep it fails nothing
  await kvs.set(rollbackRecordKey(key), { issueKey }).catch((err) => console.error('sherlog rollback record not kept', key, err));
  // the change named, when the store saw one: its ReplicaSet, namespace and time, and for an Argo CD sync, a Flux
  // revision, a Helm release revision or a version first seen in Datadog also its kind and what names it (Teamwork
  // Graph's deploy is never stored)
  const seen = run.deploy;
  const deploy = seen?.at != null ? { replicaset: seen.replicaset ?? null, namespace: seen.namespace ?? null, at: seen.at,
    ...(seen.kind && seen.kind !== 'replicaset' ? Object.fromEntries(['kind', 'app', 'object', 'name', 'revision', 'release', 'version']
      .filter((field) => seen[field] != null).map((field) => [field, seen[field]])) : {}) } : null;
  await note(issueKey, 'rollback-requested', { requestId: run.requestId, change: key, workType: type.name, service: run.verdict.answer, deploy });
  return { key, type: type.name };
}

/** After the team's rollback: ask Sherlog whether the outage stopped, keep the answer, and say so on the incident and
    on the rollback request. Only for an incident investigated from monitoring, the store being what is read again.
    `auto` is the rollback request whose move to a done status ran the check by itself (onIssueUpdated). */
export async function verifyFix(issueKey, auto = null) {
  const run = await readRun(issueKey);
  if (!run?.rollbackKey) return { error: 'Request the rollback first, then check the fix once it is done.' };
  if (run.kind !== 'monitoring') return { error: 'The fix can be checked for an incident investigated from monitoring.' };
  // a run on the demo store is checked there, whatever the site has connected since (or never connected)
  const connected = run.demo ? DEMO_STORE : await connectedStore();
  if (!connected) return { error: NOT_CONNECTED };
  // without the moment it read, the check would compare against the wrong window: refuse rather than guess
  if (run.end == null) return { error: 'This run is older than the fix check. Investigate from monitoring again, then check the fix.' };
  const { end } = run;
  const { store } = connected;
  // the demo store has no "now" of its own: its outage is replayed with the service rolled back, in the app
  const now = Date.now() / 1000;
  const found = store.demo ? await verifyDemoFix(end, run.verdict.answer)
    : await verifyStoreFix(store, end, now, getOf(connected), run.onset?.guard, run.reading, run.verdict.answer);
  // when each window read ends, in unix seconds: the incident's, and the one after the rollback (Datadog's, a minute
  // ago: src/run.js verifyStoreFix)
  const afterEnd = Math.round(store.datadog ? now - LAG_SECONDS : now);
  return keepFix(issueKey, run, found, { auto, ownReadings: !store.demo, read: { incidentEnd: end, afterEnd } });
}

/** A fix check's result, kept on the incident's run, indexed for JQL, and said on the incident and on the rollback
    request, whatever it was read from, and written to the incident's record with `read`, what was read (when each
    window ends, or which files). `ownReadings`: it read the team's own readings, whose outline after the rollback goes
    beside the charted reading. */
async function keepFix(issueKey, run, found, { auto = null, ownReadings = true, read = null } = {}) {
  // `partly`: the outage's symptoms stopped, said as such and never a verified fix (src/run.js symptomsStopped)
  const fixCheck = { at: Date.now(), cleared: !!found.cleared, ...(found.partly ? { partly: true } : {}), service: run.verdict.answer,
    method: found.method, stillAbnormal: (found.still_abnormal || []).slice(0, 8), ...(auto ? { auto } : {}) };
  // the check takes seconds: if a new run started meanwhile, keep that run and say so, rather than write over it
  const now = await readRun(issueKey);
  if (now?.requestId !== run.requestId) return { error: 'A new run started while the fix was checked. Check again when it is done.' };
  // the charted reading's outline after the rollback, from the team's own readings only: the demo's replay answers
  // whether the outage stopped and returns no readings (what is kept: src/evidence.js)
  const reading = ownReadings && now.reading ? withAfter(now.reading, found.after) : now.reading;
  const checked = { ...now, fixCheck, ...(reading ? { reading } : {}) };
  await kvs.set(runKey(issueKey), checked);
  await indexVerdict(issueKey, checked);
  await note(issueKey, 'fix-check', { requestId: run.requestId, result: fixCheck.cleared ? 'cleared' : fixCheck.partly ? 'partly' : 'still going',
    service: fixCheck.service, method: fixCheck.method, stillAbnormal: fixCheck.stillAbnormal, auto, read });
  const body = oneLine(`${fixLine(fixCheck)}${auto && !fixCheck.cleared ? SETTLING : ''}`);
  for (const key of [issueKey, run.rollbackKey]) {
    await postInternal(key, body).catch((err) => console.error('sherlog fix comment failed', key, err));
  }
  return { fixCheck, reading: checked.reading };
}

// a check that ran by itself may have run before the readings settled: say what to do, rather than alarm
const SETTLING = ' Readings can take a few minutes to settle after a rollback: check again in the Sherlog panel on the incident.';

/** Where an after-window file is claimed, so the same attachment event delivered again checks nothing twice. */
const afterFileKey = (attachmentId) => `after-file:${attachmentId}`;

/** After the team's rollback, for an incident investigated from an attached file (its store out of Atlassian's
    reach): the 10 minutes after the rollback, attached to the incident or to its rollback request as an after-window
    (src/auto.js), against the incident's own 10 minutes, read again from the file its run investigated. The check
    verifyStoreFix makes on two reads of a store, on the two files instead (src/run.js verifyFileFix), kept and said as
    a store check is, its `method` 'upload'. A file that cannot be checked gets the reason, and nothing is kept. */
export async function verifyAttachedFix(attachedTo, attachmentId, doc) {
  const after = readAfterWindow(doc);
  if (after.error) return after;
  // the same attachment event delivered again after its check: nothing more is checked or said
  if (await kvs.get(afterFileKey(attachmentId))) return { repeat: true };
  const { incident } = after;
  const run = await readRun(incident);
  if (!run) return { error: `${incident} has no Sherlog investigation, so there is no fix to check.` };
  if (attachedTo !== incident && run.rollbackKey !== attachedTo) {
    return { error: `These 10 minutes are for ${incident}: attach them there, or to its rollback request.` };
  }
  if (run.kind !== 'upload') {
    return { error: `${incident} was not investigated from an attached file, so its fix is not checked from one. One `
      + 'investigated from your monitoring is checked with Verify the fix in the Sherlog panel.' };
  }
  if (!run.rollbackKey) return { error: 'Request the rollback first, then check the fix once it is done.' };
  // as when the request is moved to done (onIssueUpdated): a fix already seen to work needs no second check
  if (run.fixCheck?.cleared) return { error: `The fix of ${incident} is already verified.` };
  if (!run.attachmentId) {
    return { error: "This run is older than the fix check from a file. Attach the incident's 10 minutes again to "
      + 'investigate them, request the rollback, then attach the 10 minutes after it.' };
  }
  const before = await readAttachment(run.attachmentId);
  if (JSON.stringify(before?.series) === JSON.stringify(after.doc.series)) {
    return { error: "This file holds the incident's own 10 minutes again, not the 10 minutes after the rollback." };
  }
  const found = verifyFileFix(before, after.doc, run.reading, run.verdict.answer);
  // two deliveries in the same instant: the file is claimed in one storage step that hands back what it replaced
  const replaced = await kvs.set(afterFileKey(attachmentId), { issueKey: incident }, { keyPolicy: 'OVERRIDE', returnValue: 'PREVIOUS' });
  if (replaced?.value) return { repeat: true };
  // a check that kept nothing lets the file go, so the same event delivered again is checked again
  const release = () => kvs.delete(afterFileKey(attachmentId));
  const kept = await keepFix(incident, run, found, { read: { incidentFile: run.attachmentId, afterFile: attachmentId } }).catch(async (err) => {
    await release();
    throw err;
  });
  if (kept.error) await release();
  return kept;
}
