// What the panel, the settings and dashboard pages, the Rovo actions, the triggers and the queue consumer share: the
// run kept in app storage, the team's monitoring store and its fetch, the permission check, and the Jira writes.
import api, { fetch, route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { makeClient, SherlogError } from './sherlog.js';
import { propertyOf } from './dashboard.js';
import { DEMO_URL, authHeader } from './settings.js';
import { demoGet } from './demo-store.js';
import { NO_LAB, NO_STORE, noEgress } from './edition.js';

export const json = { Accept: 'application/json', 'Content-Type': 'application/json' };
const MAX_ANSWER_CHARS = 5_000_000; // one query's answer; ten minutes of a few dozen series is far less

export const USAGE_KEY = 'usage';
export const runKey = (issueKey) => `run:${issueKey}`;
export const readRun = async (issueKey) => (await kvs.get(runKey(issueKey))) ?? null;
export const historyKey = (issueKey) => `history:${issueKey}`;
const refuseLab = async () => { throw new SherlogError(NO_LAB); };
/** Sherlog's lab; in the Forge-only edition, a refusal before anything is sent. */
export const sherlog = (cloudId) => makeClient({ fetch: noEgress() ? refuseLab : fetch, key: process.env.SHERLOG_PARTNER_KEY, site: cloudId });

export async function readAttachment(id) {
  const res = await api.asApp().requestJira(route`/rest/api/3/attachment/content/${id}?redirect=false`);
  if (!res.ok) throw new SherlogError(`Could not read the attachment (Jira answered ${res.status}).`);
  try {
    return JSON.parse(await res.text());
  } catch {
    throw new SherlogError('The attachment is not valid JSON: it should be a sherlog-incident/1 document.');
  }
}

/** An internal comment (never shown to JSM customers) with any ADF body. */
export async function postInternal(issueKey, body) {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body, properties: [{ key: 'sd.public.comment', value: { internal: true } }] }),
  });
  if (!res.ok) throw new Error(`Jira refused the comment (${res.status}).`);
}

/** One paragraph of plain text, as a comment's body. */
export const oneLine = (text) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

// --- the team's monitoring store, kept by a Jira admin on the settings page ------------------------------------

export const SOURCE_KEY = 'source';
/** When the resolve gate last ran, on which work item and what it decided: settings shows it as "seen working". */
export const GATE_SEEN_KEY = 'gate:seen';
export const TOKEN_KEY = 'source-token';
export const NOT_CONNECTED = 'Connect your monitoring first: a Jira admin can add it in Jira settings, Apps, Sherlog settings.';

/** The connected store as kept, and its token, or null when none is connected. */
export async function connectedStore() {
  const kept = await kvs.get(SOURCE_KEY);
  if (!kept?.url) return null;
  return { store: kept, token: kept.demo ? null : await kvs.getSecret(TOKEN_KEY) };
}

/** Sherlog's demo store, as a connected store: no token, and its outage's truth is known. */
export const DEMO_STORE = { store: { url: DEMO_URL, demo: true }, token: null };

/** GET one query_range URL from the store, straight from Atlassian, with the store's token if it has one. */
export const storeGet = (token) => async (url) => {
  // the demo store is bundled in the app (src/demo-store.js): answered here, its outage in progress now
  if (url.startsWith(`${DEMO_URL}/`)) return demoGet(Date.now() / 1000)(url);
  if (noEgress()) throw new SherlogError(NO_STORE);
  let res;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json', ...authHeader(token) } });
  } catch (err) {
    console.error('sherlog store fetch failed', err?.message);
    throw new SherlogError('Sherlog could not reach your monitoring store. A Jira admin saves it in Sherlog settings and approves '
      + 'the connection Atlassian asks about; the store must be reachable from the internet.');
  }
  const text = await res.text();
  if (text.length > MAX_ANSWER_CHARS) throw new SherlogError("Your store's answer is too large for one 10-minute window.");
  if (!res.ok) throw new SherlogError(`Your monitoring store answered ${res.status}${[401, 403].includes(res.status) ? ': check its token in Sherlog settings' : ''}.`);
  try {
    return JSON.parse(text);
  } catch {
    throw new SherlogError('Your monitoring store did not answer with JSON: give the base URL of its Prometheus API.');
  }
};

// --- who may do what: Jira's own answer, asked as the person -----------------------------------------------------

/** Whether the person asking holds a Jira permission: on the site, or on one work item (`issueKey`) or project
    (`projectKey`). Jira's own answer, asked as them.
    @param {string} permission @param {Record<string, string>} [on] */
export async function holds(permission, on = {}) {
  const query = new URLSearchParams({ ...on, permissions: permission });
  const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?${query}`, { headers: json });
  return res.ok && !!(await res.json())?.permissions?.[permission]?.havePermission;
}

/** Whether the person asking is a Jira admin: settings are theirs alone, whatever page sent the request. */
export const isAdmin = () => holds('ADMINISTER');

/** Why Sherlog will not write about this work item for the person asking, or null when they may edit it in Jira.
    The app itself could write anywhere, so the panel and Rovo ask this before anything is written. */
export async function editRefusal(issueKey) {
  try {
    if (await holds('EDIT_ISSUES', { issueKey })) return null;
  } catch (err) {
    console.error('sherlog permission check failed', issueKey, err);
    return `Sherlog could not check your permission on ${issueKey}. Try again in a minute.`;
  }
  return `Only people who can edit ${issueKey} in Jira can do this. Ask a Jira admin for the Edit work items permission.`;
}

export const cantCreate = (project) => `You can't create work items in ${project}. Pick a project where you can.`;

export const issueKeyOf = (context) => context?.extension?.issue?.key;

/** A panel resolver that writes for the person asking: it runs only when they may edit the work item, else it
    answers the refusal in the field the panel shows (`refused` or `error`). */
export const forEditors = (field, fn) => async (req) => {
  const refusal = await editRefusal(issueKeyOf(req.context));
  return refusal ? { [field]: refusal } : fn(req);
};

// --- the work item, read and written as the app ---------------------------------------------------------------

/** Best effort: the verdict as a JQL-searchable issue property. A failure is logged and never fails the run. */
export async function indexVerdict(issueKey, run) {
  try {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/properties/sherlog.verdict`, {
      method: 'PUT', headers: json, body: JSON.stringify(propertyOf(run)),
    });
    if (!res.ok) console.log('sherlog verdict property refused', issueKey, res.status);
  } catch (err) {
    console.log('sherlog verdict property failed', issueKey, err?.message ?? err);
  }
}

/** The work item's type and labels, read once as the app: enough to tell a real incident. */
export async function typeAndLabels(issueKey) {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=issuetype,labels`, { headers: json });
  if (!res.ok) throw new SherlogError(`Jira answered ${res.status} for ${issueKey}.`);
  return (await res.json()).fields || {};
}
