// The rollback request Sherlog files for a verified answer, and the fix check after the team's rollback: from the
// panel's buttons, or by itself when the request is moved to a done status (onIssueUpdated in src/triggers.js).
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { verifyStoreFix } from './run.js';
import { fixLine, toRollbackAdf } from './report.js';
import { canRequestRollback, pickWorkType, rollbackRecordKey } from './rollback.js';
import { withAfter } from './evidence.js';
import { verifyDemoFix } from './demo-store.js';
import { DEMO_STORE, NOT_CONNECTED, connectedStore, indexVerdict, json, oneLine, postInternal, readRun, runKey, storeGet } from './shared.js';

/** File a rollback request for the verified answer, as the person, in the incident's project, linked to it. */
export async function requestRollback(issueKey) {
  const run = await readRun(issueKey);
  if (run?.rollbackKey) return { key: run.rollbackKey };
  if (!canRequestRollback(run)) return { error: 'Only a finished, verified answer from telemetry can be proposed for a rollback.' };
  const user = api.asUser();
  const found = await user.requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary,project`, { headers: json });
  if (!found.ok) return { error: `Jira answered ${found.status} for ${issueKey}.` };
  const { fields } = await found.json();
  const project = fields.project.key;
  const meta = await user.requestJira(route`/rest/api/3/issue/createmeta/${project}/issuetypes`, { headers: json });
  const types = meta.ok ? ((await meta.json()).issueTypes || []) : [];
  const fileAs = async (type) => user.requestJira(route`/rest/api/3/issue`, {
    method: 'POST', headers: json,
    body: JSON.stringify({ fields: { project: { key: project }, issuetype: { id: type.id },
      summary: `${run.demo ? '[Demo store] ' : ''}Roll back ${run.verdict.answer}: root cause of ${issueKey} (Sherlog)`.slice(0, 255),
      description: toRollbackAdf(run, { key: issueKey, summary: (fields.summary || '').trim() }) } }),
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
  await kvs.set(runKey(issueKey), { ...run, rollbackKey: key });
  // the way back from the request to its incident, for the fix check that runs by itself when the request is done;
  // a request without it is still found through its summary (onIssueUpdated), so failing to keep it fails nothing
  await kvs.set(rollbackRecordKey(key), { issueKey }).catch((err) => console.error('sherlog rollback record not kept', key, err));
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
  const { store, token } = connected;
  // the demo store has no "now" of its own: its outage is replayed with the service rolled back, in the app
  const found = store.demo ? await verifyDemoFix(end, run.verdict.answer)
    : await verifyStoreFix(store, end, Date.now() / 1000, storeGet(token), run.onset?.guard, run.reading);
  const fixCheck = { at: Date.now(), cleared: !!found.cleared, service: run.verdict.answer, method: found.method,
    stillAbnormal: (found.still_abnormal || []).slice(0, 8), ...(auto ? { auto } : {}) };
  // the check takes seconds: if a new run started meanwhile, keep that run and say so, rather than write over it
  const now = await readRun(issueKey);
  if (now?.requestId !== run.requestId) return { error: 'A new run started while the fix was checked. Check again when it is done.' };
  // the charted reading's outline after the rollback, from the team's own store only: the demo's replay answers
  // whether the outage stopped and returns no readings (what is kept: src/evidence.js)
  const reading = !store.demo && now.reading ? withAfter(now.reading, found.after) : now.reading;
  const checked = { ...now, fixCheck, ...(reading ? { reading } : {}) };
  await kvs.set(runKey(issueKey), checked);
  await indexVerdict(issueKey, checked);
  const body = oneLine(`${fixLine(fixCheck)}${auto && !fixCheck.cleared ? SETTLING : ''}`);
  for (const key of [issueKey, run.rollbackKey]) {
    await postInternal(key, body).catch((err) => console.error('sherlog fix comment failed', key, err));
  }
  return { fixCheck, reading: checked.reading };
}

// a check that ran by itself may have run before the readings settled: say what to do, rather than alarm
const SETTLING = ' Readings can take a few minutes to settle after a rollback: check again in the Sherlog panel on the incident.';
