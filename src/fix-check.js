// The rollback request Sherlog files for a verified answer, and the fix check after the team's rollback: from the
// panel's buttons, or by itself when the request is moved to a done status (onIssueUpdated in src/triggers.js), or,
// for an incident investigated from an attached file, when the 10 minutes after the rollback are attached
// (onAttachmentEvent there).
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { expectedFromFile, expectedFromStore, verifyFileFix, verifyStoreFix } from './run.js';
import { fixLine, toRollbackAdf } from './report.js';
import { canRequestRollback, nextRollbackOf, pickWorkType, reachedOnlyOf, rollbackRecordKey, rolledBackOf, wrongFirstOf } from './rollback.js';
import { withAfter } from './evidence.js';
import { demoGet, verifyDemoFix } from './demo-store.js';
import { readAfterWindow } from './auto.js';
import { graphDeployOf } from './teamwork-graph.js';
import { note } from './record.js';
import { LAG_SECONDS } from './datadog.js';
import { DEMO_STORE, NOT_CONNECTED, connectedStore, getOf, indexVerdict, json, oneAtATime, oneLine, patchRun, postInternal,
  readAttachment, readRun, replaceRun } from './shared.js';

/** File a rollback request for the verified answer, as the person, in the incident's project, linked to it, naming
    the production deploy and pull request Teamwork Graph shows them on site `cloudId`, when it shows one.
    `next`: the request after one whose rollback did not stop the outage, for the service its fix check said to look
    at next (src/rollback.js nextRollbackOf). `wrongFirst`: on a demo incident, a wrong service rolled back first on
    purpose, to see that loop. */
export async function requestRollback(issueKey, cloudId, { next = false, wrongFirst = false } = {}) {
  const run = await readRun(issueKey);
  if (next) {
    const service = nextRollbackOf(run);
    if (!service) return { error: 'A next rollback can be requested once a fix check found the outage still going and said where to look next.' };
    return fileOnce(issueKey, cloudId, run, service);
  }
  if (run?.rollbackKey) return { key: run.rollbackKey };
  if (!canRequestRollback(run)) return { error: 'Only a finished, verified answer from telemetry can be proposed for a rollback.' };
  if (!wrongFirst) return fileOnce(issueKey, cloudId, run, run.verdict.answer);
  const wrong = wrongFirstOf(run);
  if (!wrong) return { error: 'A wrong service can be rolled back first on a demo incident whose outage reached more than its root cause.' };
  return fileOnce(issueKey, cloudId, run, wrong, true);
}

/** What a filed request answers the panel with beyond its key: the service, when it is not simply the root cause
    named, and the rollbacks before it that did not stop the outage. */
const chainOf = (run) => ({ ...(run.rollbackOf ? { service: run.rollbackOf } : {}), ...(run.tried?.length ? { tried: run.tried } : {}) });

/** One request at a time for an incident: a second ask in the same moment gets the one being filed, never a twin. */
function fileOnce(issueKey, cloudId, run, service, wrongFirst = false) {
  const filed = async () => {
    const now = await readRun(issueKey);
    return now?.rollbackKey && now.rollbackKey !== run.rollbackKey ? { key: now.rollbackKey, ...chainOf(now) } : null;
  };
  return oneAtATime(`rollback-filing:${issueKey}`, run.requestId, filed, () => fileRollback(issueKey, cloudId, run, service, wrongFirst),
    'A rollback request for this incident is being filed right now. Open the incident again in a moment to see it.');
}

export const EXPECTED_BUDGET_MS = 8 * 1000; // a rollback request is never kept waiting on a slow store: it is filed without the list

/** `work`'s answer, or null when it takes over `ms`. */
function within(ms, work) {
  let timer;
  return Promise.race([work, new Promise((resolve) => { timer = setTimeout(resolve, ms, null); })]).finally(() => clearTimeout(timer));
}

/** What fixed will look like for this run, written before its rollback (src/run.js expectedOf), from the incident's
    own 10 minutes read again: the store's, the demo store's, or the file it was investigated from. Null when they
    cannot be read: the request is filed without it, and the fix check judges as it always did. */
async function expectedFor(run) {
  try {
    if (run.kind === 'upload') return run.attachmentId ? expectedFromFile(await readAttachment(run.attachmentId)) : null;
    if (run.kind !== 'monitoring' || run.end == null) return null;
    const connected = run.demo ? DEMO_STORE : await connectedStore();
    if (!connected) return null;
    return await within(EXPECTED_BUDGET_MS, expectedFromStore(connected.store, run.end, run.demo ? demoGet(run.end) : getOf(connected), run.onset?.guard));
  } catch (err) {
    console.error('sherlog expected readings not written', err);
    return null;
  }
}

/** `service`: what to roll back, the root cause named or another (requestRollback). A request after a rollback that
    did not stop the outage keeps that rollback, and what its fix check showed, in the run's `tried`, and starts the
    incident's fix check over. What fixed will look like is written before the first rollback and stands for the rest. */
async function fileRollback(issueKey, cloudId, run, service, wrongFirst = false) {
  const user = api.asUser();
  const { answer } = run.verdict;
  const tried = run.rollbackKey ? [...(run.tried ?? []), { service: rolledBackOf(run), rollbackKey: run.rollbackKey,
    ...(run.fixCheck?.next ? { next: run.fixCheck.next } : {}) }] : [];
  const chain = service !== answer || tried.length ? { service, tried, wrongFirst } : null;
  const why = wrongFirst ? 'wrong on purpose, demo for' : service === answer ? 'root cause of' : 'next suspect for';
  const found = await user.requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,project`, { headers: json });
  if (!found.ok) return { error: `Jira answered ${found.status} for ${issueKey}.` };
  const { fields } = await found.json();
  const project = fields.project.key;
  const meta = await user.requestJira(route`/rest/api/3/issue/createmeta/${project}/issuetypes`, { headers: json });
  const types = meta.ok ? ((await meta.json()).issueTypes || []) : [];
  const graph = service === answer ? await graphDeployOf(run, cloudId, user) : null; // the deploy shown is the root cause's
  const expected = tried.length ? run.expected ?? null : await expectedFor(run);
  const fileAs = async (type) => user.requestJira(route`/rest/api/3/issue`, {
    method: 'POST', headers: json,
    body: JSON.stringify({ fields: { project: { key: project }, issuetype: { id: type.id },
      summary: `${run.demo ? '[Demo store] ' : ''}Roll back ${service}: ${why} ${issueKey} (Sherlog)`.slice(0, 255),
      description: toRollbackAdf(run, { key: issueKey, summary: (fields.summary || '').trim() }, graph, expected, chain) } }),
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
  // the earlier rollback's fix check is left out of the run: what it showed is kept in `tried`
  await replaceRun(issueKey, run.requestId, ({ fixCheck, ...now }) => ({ ...now, rollbackKey: key, ...(chain ? { rollbackOf: service } : {}),
    ...(tried.length ? { tried } : expected?.length ? { expected } : {}) }));
  // the way back from the request to its incident, for the fix check that runs by itself when the request is done;
  // a request without it is still found through its summary (onIssueUpdated), so failing to keep it fails nothing
  await kvs.set(rollbackRecordKey(key), { issueKey }).catch((err) => console.error('sherlog rollback record not kept', key, err));
  // the change named, when the store saw one: its ReplicaSet, namespace and time, and for an Argo CD sync, a Flux
  // revision, a Helm release revision or a version first seen in Datadog also its kind and what names it (Teamwork
  // Graph's deploy is never stored)
  const seen = service === answer ? run.deploy : null;
  const deploy = seen?.at != null ? { replicaset: seen.replicaset ?? null, namespace: seen.namespace ?? null, at: seen.at,
    ...(seen.kind && seen.kind !== 'replicaset' ? Object.fromEntries(['kind', 'app', 'object', 'name', 'revision', 'release', 'version']
      .filter((field) => seen[field] != null).map((field) => [field, seen[field]])) : {}) } : null;
  // what fixed will look like goes into the signed record now, before the rollback: the fix check is scored against it
  const last = tried.at(-1);
  const entry = await note(issueKey, 'rollback-requested', { requestId: run.requestId, change: key, workType: type.name, service, deploy,
    ...(last ? { after: { service: last.service, change: last.rollbackKey } } : {}), ...(wrongFirst ? { wrongFirst: true } : {}),
    ...(!tried.length && expected?.length ? { expects: expected } : {}) });
  const reply = { key, type: type.name, ...(chain ? { service } : {}), ...(tried.length ? { tried } : {}) };
  if (tried.length || !expected?.length) return reply;
  // "signed" is said only of a list the record holds: its entry's number is kept, and named wherever the list is
  if (entry) await patchRun(issueKey, run.requestId, { expectedEntry: entry.seq });
  return { ...reply, expected, ...(entry ? { expectedEntry: entry.seq } : {}) };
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
  const service = rolledBackOf(run);
  const found = store.demo ? await verifyDemoFix(end, service, run.expected)
    : await verifyStoreFix(store, end, now, getOf(connected), run.onset?.guard, run.reading, service, undefined, run.expected);
  // when each window read ends, in unix seconds: the incident's, and the one after the rollback (Datadog's, a minute
  // ago: src/run.js verifyStoreFix)
  const afterEnd = Math.round(store.datadog ? now - LAG_SECONDS : now);
  return keepFix(issueKey, run, found, { auto, ownReadings: !store.demo, read: { incidentEnd: end, afterEnd } });
}

/** On a demo incident only: what the fix check would say had the team rolled back, instead of the root cause Sherlog
    named, a service the outage only reached (the first other one its answer explains). The demo store replays it
    in the app, with no AI and nothing of the team's read. Nothing is kept: it is not the incident's fix check, so the
    resolve gate, the dashboard and the record never see it. */
export async function replayWrongRollback(issueKey) {
  const run = await readRun(issueKey);
  const answer = run?.verdict?.answer;
  if (!run?.demo || run.kind !== 'monitoring' || !answer || run.end == null) {
    return { error: 'A wrong rollback can be replayed on a demo incident whose root cause Sherlog named.' };
  }
  const service = reachedOnlyOf(run);
  if (!service) return { error: `This outage reached no service but ${answer}, so there is no other one to roll back.` };
  const found = await verifyDemoFix(run.end, service);
  return { whatIf: { cleared: !!found.cleared, service, method: found.method, stillAbnormal: (found.still_abnormal || []).slice(0, 8),
    ...(found.next ? { next: found.next } : {}) } };
}

/** A fix check's result, kept on the incident's run, indexed for JQL, and said on the incident and on the rollback
    request, whatever it was read from, and written to the incident's record with `read`, what was read (when each
    window ends, or which files). `ownReadings`: it read the team's own readings, whose outline after the rollback goes
    beside the charted reading. */
async function keepFix(issueKey, run, found, { auto = null, ownReadings = true, read = null } = {}) {
  // `partly`: the outage's symptoms stopped, said as such and never a verified fix (src/run.js symptomsStopped)
  const service = rolledBackOf(run);
  const fixCheck = { at: Date.now(), cleared: !!found.cleared, ...(found.partly ? { partly: true } : {}), service,
    method: found.method, stillAbnormal: (found.still_abnormal || []).slice(0, 8), ...(auto ? { auto } : {}),
    // what a rollback that did not stop the outage showed, and where to look next (src/run.js lookNext)
    ...(found.next ? { next: found.next } : {}),
    // the readings written down before the rollback, each against its limit now (src/run.js expectedOf), and the
    // record entry that holds them, when it was written
    ...(found.expected ? { expected: found.expected, ...(run.expectedEntry ? { expectedEntry: run.expectedEntry } : {}) } : {}),
    // the incident's chain of rollbacks: those before this one, whose fix checks found the outage still going; and
    // the root cause Sherlog named, when this rollback is of another service (src/report.js chainLine)
    ...(run.tried?.length ? { tried: run.tried.map((t) => t.service) } : {}), ...(service !== run.verdict.answer ? { named: run.verdict.answer } : {}) };
  // the check takes seconds: if a new run started meanwhile, keep that run and say so, rather than write over it
  // or the next rollback was requested meanwhile: this check read the one before it, and is not that request's. Kept on
  // the run as it is stored at the write, so the team's word given meanwhile stays (src/shared.js replaceRun)
  const checked = await replaceRun(issueKey, run.requestId, (now) => {
    if (now.rollbackKey !== run.rollbackKey) return null;
    // the charted reading's outline after the rollback, from the team's own readings only: the demo's replay answers
    // whether the outage stopped and returns no readings (what is kept: src/evidence.js)
    const reading = ownReadings && now.reading ? withAfter(now.reading, found.after) : now.reading;
    return { ...now, fixCheck, ...(reading ? { reading } : {}) };
  });
  if (!checked) {
    return { error: (await readRun(issueKey))?.requestId === run.requestId
      ? 'The next rollback was requested while the fix was checked. Check the fix when that rollback is done.'
      : 'A new run started while the fix was checked. Check again when it is done.' };
  }
  await indexVerdict(issueKey, checked);
  await note(issueKey, 'fix-check', { requestId: run.requestId, result: fixCheck.cleared ? 'cleared' : fixCheck.partly ? 'partly' : 'still going',
    service: fixCheck.service, method: fixCheck.method, stillAbnormal: fixCheck.stillAbnormal, auto, read, ...(fixCheck.next ? { next: fixCheck.next } : {}),
    ...(fixCheck.expected ? { held: { back: fixCheck.expected.filter((r) => r.back).length, of: fixCheck.expected.length } } : {}) });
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
  const found = verifyFileFix(before, after.doc, run.reading, rolledBackOf(run), run.expected);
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
