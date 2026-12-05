// The alert intake (manifest.yml, webtrigger sherlog-intake): Alertmanager, Grafana alerting or
// scripts/push-incident.mjs --to-webtrigger POST straight into Forge, with no Jira API token. A firing alert group
// files an incident in the project a Jira admin picked, once per group (as push-incident.mjs --serve does), and it is
// investigated from the site's store when there is one, as any new incident is. A sherlog-incident/1 document is
// attached to its work item as the app and handed to the attachment trigger's own handler, so it is investigated, or
// its fix checked, exactly as an attached file is: Jira tells that trigger nothing of the app's own attachments
// (ignoreSelf). A resolved group whose rollback request is done checks the fix from the store again. Nothing is
// fetched: the data comes in.
//
// Quoted from Forge's documentation (the web trigger module's manifest reference, Web triggers, the web trigger
// events reference, and the invocation limits):
// - "Web trigger URLs are publicly available and are not authenticated by the Forge platform." "You should implement
//   your own authentication logic inside the handler to verify incoming requests." So the caller sends the secret a
//   Jira admin made in Sherlog settings (a Forge secret, shown once, rotatable) as `Authorization: Bearer …`, which
//   Alertmanager's and Grafana's webhooks can send; it is compared in constant time before the body is read. (The
//   manifest's `hmacSharedSecret` authentication has the caller sign each request, which Alertmanager cannot.)
// - "When set to `static`, the web trigger will only be able to egress data as configured in Outputs", "Dynamic web
//   triggers ... are not eligible for the Runs on Atlassian program", and "The function response uses `outputKey` to
//   return the configured response under `outputs`, matching on `key`." So every answer here is an output key (OUT),
//   whose fixed status and words are in the manifest: nothing of the site's goes back to the caller, and the
//   Forge-only edition stays eligible (`forge eligibility` reports a dynamic one as HAS_EGRESS_WEBTRIGGER_MODULE).
// - A request's `headers` are "nameOfTheHeader: array of strings", its `body` the "HTTP request body" (a string), and
//   its `queryParameters` "{ [key: string]: string[] }". "Atlassian user information is not attached to invocations":
//   Jira is asked as the app. An invocation's request is at most 5 MB and a web trigger runs for at most 55 seconds,
//   so the investigation itself is queued (src/start.js).
// https://developer.atlassian.com/platform/forge/manifest-reference/modules/web-trigger/
// https://developer.atlassian.com/platform/forge/events-reference/web-trigger/
import api, { route } from '@forge/api';
// read when settings ask, so the modules that import this one load with or without it
import * as forgeApi from '@forge/api';
import { kvs } from '@forge/kvs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { MAX_SUMMARY_CHARS, adf, alertText, clipped, firingOf, incidentType, utc } from './alerts.js';
import { FORMAT, ISSUE_KEY, MAX_ATTACHMENT_BYTES, readAfterWindow, saysWindow } from './auto.js';
import { isProjectKey } from './demo.js';
import { readDoc } from './engine/incident.js';
import { verifyFix } from './fix-check.js';
import { countIntake } from './limits.js';
import { SherlogError } from './sherlog.js';
import { inDoneStatus, onAttachmentEvent, onIssueCreated } from './triggers.js';
import { SOURCE_KEY, isAdmin, json, readRun } from './shared.js';

export const INTAKE_MODULE = 'sherlog-intake';
/** {projectKey, secretAt}: the project new incidents are filed in, and when the secret was made. */
export const INTAKE_KEY = 'intake';
// the name the secret is kept under in Forge's secret storage, not the secret itself, which is made at random in settings
// nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
export const INTAKE_SECRET = 'intake-secret'; // a Forge secret, never sent back to a page
const USAGE_KEY = 'intake:usage';
/** The answers, by the key of the manifest's static output that says each (test/edition.test.js checks both). */
export const OUT = { accepted: 'accepted', notPost: 'not-post', unauthorized: 'unauthorized', bad: 'bad-request',
  tooLarge: 'too-large', limited: 'rate-limited', notSetUp: 'not-set-up', failed: 'failed' };
const SECRET_BYTES = 32;
const FILING_MS = 2 * 60 * 1000; // a group claimed this long ago and still not filed: that filing died (55 s at most)
const ALERT_RESOLVED = 'its alert'; // the fix check's `auto`: "Checked by itself when its alert was resolved."
const SAID = 'Sent to Sherlog by its alert intake';
const FROM_STORE = `${SAID}: Sherlog investigates it from your monitoring by itself.`;
const PUSH_IT = `${SAID}. Sherlog reads no store for it: send its 10 minutes with scripts/push-incident.mjs --to-webtrigger, `
  + "giving this work item's key with --issue.";
const FROM_FILE = `${SAID}: Sherlog investigates the attached file by itself, inside Atlassian.`;

/** A request the caller should not send again as it is (400), with why, for the log. */
const refused = (why) => Object.assign(new SherlogError(why), { status: 400 });
const digest = (text) => createHash('sha256').update(text).digest();

/** The one bearer token in the Authorization header, or null: none, two, or another scheme. */
function bearerOf(headers) {
  const values = Object.entries(headers ?? {}).filter(([name]) => name.toLowerCase() === 'authorization').flatMap(([, v]) => [v].flat());
  return values.length === 1 ? /^Bearer (\S+)$/i.exec(String(values[0]))?.[1] ?? null : null;
}

/** Whether the caller sent the secret: their digests compared, so in constant time whatever its length. The deploy
    guard (src/deploy-guard.js) checks its own secret with it too. */
export function sentSecret(headers, secret) {
  const given = bearerOf(headers);
  return !!secret && given !== null && timingSafeEqual(digest(given), digest(secret));
}

/** One more request counted for the site this hour under `key` (the intake's, or the deploy guard's), or false when
    its share is used (src/limits.js).
    ponytail: read then write, so requests in the same instant can count once between them; a flood guard, not a bill. */
export async function counted(key) {
  const next = countIntake(await kvs.get(key), new Date());
  if (next) await kvs.set(key, next);
  return !!next;
}

/** A new secret for a web trigger, shown this once: kept as the Forge secret `name`, and when it was made in the
    record `key`; the one before stops working at once. */
export async function rotateSecret(name, key) {
  const secret = randomBytes(SECRET_BYTES).toString('base64url');
  const secretAt = Date.now();
  await kvs.setSecret(name, secret);
  await kvs.set(key, { ...((await kvs.get(key)) ?? {}), secretAt });
  return { secret, secretAt };
}

/** The address Forge gives this installation's web trigger `module`, or null when Forge cannot say just now (logged
    as `what`'s). Never the secret. */
export const addressOf = (module, what) => forgeApi.webTrigger.getUrl(module).catch((err) => {
  console.error(`sherlog ${what} address not read`, err);
  return null;
});

/** A query parameter given at most once: its value, or null. */
function param(query, name) {
  const values = [query[name] ?? []].flat();
  if (values.length > 1) throw refused(`?${name}= was given ${values.length} times`);
  return values.length ? String(values[0]) : null;
}

/** One request to Jira as the app, its JSON answer; a refusal throws, in words. */
async function jira(path, what, init = {}) {
  const res = await api.asApp().requestJira(path, { headers: json, ...init });
  if (!res.ok) throw new SherlogError(`Jira answered ${res.status} for ${what}.`);
  return res.json();
}

/** File an incident in `project`, as the app: an Incident, else a Task labelled incident (src/alerts.js
    incidentType), the latter too when an Incident's own required fields refuse it. Its key and fields. */
async function fileIncident(project, summary, lines) {
  const { issueTypes } = await jira(route`/rest/api/3/issue/createmeta/${project}/issuetypes`, `the work types of ${project}`);
  const types = Array.isArray(issueTypes) ? issueTypes : [];
  const file = async (pick) => {
    const fields = { project: { key: project }, issuetype: { id: pick.type.id }, summary, labels: pick.labels, description: adf(lines) };
    const { key } = await jira(route`/rest/api/3/issue`, `a new work item in ${project}`, { method: 'POST', body: JSON.stringify({ fields }) });
    return { key, fields: { issuetype: { name: pick.type.name }, labels: pick.labels } };
  };
  const pick = incidentType(types, false);
  if (!pick) throw new SherlogError(`Sherlog can create no work type in ${project} but sub-tasks.`);
  return file(pick).catch((err) => {
    const plain = /incident/i.test(pick.type.name) && incidentType(types, true);
    if (!plain) throw err;
    return file(plain);
  });
}

/** Attach the document to `issueKey` as the app, in a "file" part as Jira takes one; Jira's attachment. Forge's
    requestJira takes a string body, so the multipart form is written out here. A work item Jira will not show is
    refused. */
async function attach(issueKey, doc, name) {
  const boundary = `sherlog-${randomBytes(16).toString('hex')}`;
  const body = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/json\r\n\r\n`
    + `${JSON.stringify(doc)}\r\n--${boundary}--\r\n`;
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/attachments`, { method: 'POST', body,
    headers: { Accept: 'application/json', 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'X-Atlassian-Token': 'no-check' } });
  if ([403, 404].includes(res.status)) throw refused(`Jira answered ${res.status} for ${issueKey}`);
  if (!res.ok) throw new SherlogError(`Jira refused the attachment on ${issueKey} (${res.status}).`);
  const [attachment] = await res.json();
  return attachment;
}

/** A sherlog-incident/1 document: checked as an attached file is, before anything is written, then attached to the
    work item `?issue=` names, else the incident an after-window names, else a new incident (titled `?summary=`), and
    handed to the attachment trigger's handler. Only work items of the intake's project are written to. */
async function takeDocument(doc, query, project, context) {
  const issue = param(query, 'issue');
  if (issue !== null && !ISSUE_KEY.test(issue)) throw refused('?issue= must be a work item key, such as OPS-42');
  const after = saysWindow(doc) ? readAfterWindow(doc) : null;
  if (after?.error) throw refused(after.error);
  try {
    readDoc(after ? after.doc : doc);
  } catch (err) {
    throw refused(`the telemetry was refused: ${err.message}`);
  }
  const to = issue ?? after?.incident ?? null;
  if (to && to.split('-')[0] !== project) throw refused(`${to} is not in ${project}, the project picked for the alert intake`);
  const summary = clipped(param(query, 'summary') || `Incident sent to Sherlog at ${utc(Date.now() / 1000)}`, MAX_SUMMARY_CHARS);
  const key = to ?? (await fileIncident(project, summary, [FROM_FILE])).key;
  const name = `sherlog-${after ? 'after' : 'incident'}-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, '')}Z.json`;
  const { id } = await attach(key, doc, name);
  // as Jira would hand the trigger this file, were it told of the app's own; Jira's issue endpoint takes the key
  // where the event gives the issue's id
  await onAttachmentEvent({ attachment: { id, issueId: key, fileName: name, size: Buffer.byteLength(JSON.stringify(doc)) } }, context);
  return OUT.accepted;
}

/** A resolved alert's fix check: for an incident investigated from monitoring, whose rollback request is in a done
    status and whose fix is not yet seen to work, the store read again, as when the request was moved to done
    (onIssueUpdated). One investigated from a file is checked from the file of the 10 minutes after instead. Logged. */
async function checkFix(issueKey) {
  const run = await readRun(issueKey);
  if (run?.kind !== 'monitoring' || !run.rollbackKey || run.fixCheck?.cleared) return;
  try {
    if (!(await inDoneStatus(run.rollbackKey))) return;
    const found = /** @type {{ error?: string, fixCheck?: { cleared: boolean } }} */ (await verifyFix(issueKey, ALERT_RESOLVED));
    console.log('sherlog fix check on a resolved alert', issueKey, found.error ?? (found.fixCheck.cleared ? 'cleared' : 'not cleared'));
  } catch (err) {
    console.error('sherlog fix check on a resolved alert failed', issueKey, err);
  }
}

/** An Alertmanager webhook: a firing group files its incident once, kept under the group's key until it resolves; its
    resolved notice lets it go (so its next outage is a new incident) and checks the fix. Two deliveries of one group
    at once are told apart by a claim made in one storage step that hands back what it replaced. */
async function takeAlerts(payload, project, context) {
  const firing = firingOf(payload);
  const record = `alert-group:${digest(payload.groupKey).toString('hex')}`;
  if (!firing.length) {
    const kept = await kvs.get(record);
    await kvs.delete(record);
    if (kept?.issueKey) await checkFix(kept.issueKey);
    return OUT.accepted;
  }
  const claimed = /** @type {{ value?: { issueKey?: string, filing?: number } } | undefined} */ (
    await kvs.set(record, { filing: Date.now() }, { keyPolicy: 'OVERRIDE', returnValue: 'PREVIOUS' }));
  const before = claimed?.value;
  if (before?.issueKey) { // a repeat of a group filed: put back, and nothing more
    await kvs.set(record, before);
    return OUT.accepted;
  }
  if (before && Date.now() - before.filing < FILING_MS) return OUT.accepted; // being filed this moment
  let filed;
  try {
    const { summary, lines } = alertText(payload, firing[0]);
    const store = await kvs.get(SOURCE_KEY);
    filed = await fileIncident(project, summary, [...lines, store?.url && store.auto !== false ? FROM_STORE : PUSH_IT]);
    await kvs.set(record, { issueKey: filed.key, at: Date.now() });
  } catch (err) {
    await kvs.delete(record); // let go, so Alertmanager's retry files it
    throw err;
  }
  // investigated as any new incident is: Jira tells that trigger nothing of the app's own work items
  await onIssueCreated({ issue: { key: filed.key, fields: filed.fields } }, context);
  return OUT.accepted;
}

/** Checked in this order, each before the next is read: a POST, the secret, the size, the site's share, the JSON, a
    project picked. */
async function take(request, context) {
  if (request?.method !== 'POST') return OUT.notPost;
  if (!sentSecret(request.headers, await kvs.getSecret(INTAKE_SECRET))) return OUT.unauthorized;
  if (typeof request.body !== 'string') throw refused('the request has no body');
  if (Buffer.byteLength(request.body) > MAX_ATTACHMENT_BYTES) return OUT.tooLarge;
  if (!(await counted(USAGE_KEY))) return OUT.limited;
  let payload;
  try {
    payload = JSON.parse(request.body);
  } catch {
    throw refused('the body is not JSON');
  }
  const project = (await kvs.get(INTAKE_KEY))?.projectKey;
  if (!project) return OUT.notSetUp;
  return payload?.format === FORMAT ? takeDocument(payload, request.queryParameters ?? {}, project, context)
    : takeAlerts(payload, project, context);
}

/** The web trigger's function: an output key, always; a refusal or a failure is logged, never thrown. */
export async function intake(request, context) {
  try {
    return { outputKey: await take(request, context) };
  } catch (err) {
    if (err.status === 400) {
      console.log('sherlog intake refused', err.message);
      return { outputKey: OUT.bad };
    }
    console.error('sherlog intake failed', err);
    return { outputKey: OUT.failed };
  }
}

// --- Sherlog settings: a Jira admin's alone -------------------------------------------------------------------------

const NOT_ADMIN = 'Only a Jira admin can set up the alert intake.';
const admins = (fn) => async (req) => ((await isAdmin()) ? fn(req) : { error: NOT_ADMIN });
const kept = async () => (await kvs.get(INTAKE_KEY)) ?? {};

export function defineIntake(resolver) {
  resolver.define('intake:get', admins(async () => {
    const { projectKey = null, secretAt = null } = await kept();
    return { url: await addressOf(INTAKE_MODULE, 'intake'), projectKey, secretAt };
  }));
  resolver.define('intake:save', admins(async ({ payload }) => {
    const project = payload?.project;
    if (!isProjectKey(project)) return { error: 'Give the key of the project new incidents are filed in, such as OPS.' };
    const res = await api.asApp().requestJira(route`/rest/api/3/project/${project}`, { headers: json });
    if (!res.ok) return { error: `Jira answered ${res.status} for the project ${project}: check its key, and that Sherlog can see it.` };
    await kvs.set(INTAKE_KEY, { ...(await kept()), projectKey: project });
    return { projectKey: project };
  }));
  // a Jira admin's request to make a new random secret: INTAKE_SECRET names where Forge keeps it, it is not a secret
  // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
  resolver.define('intake:secret', admins(() => rotateSecret(INTAKE_SECRET, INTAKE_KEY)));
}
