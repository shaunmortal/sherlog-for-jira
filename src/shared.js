// What the panel, the settings and dashboard pages, the Rovo actions, the triggers and the queue consumer share: the
// run kept in app storage, the team's monitoring store and its fetch, the permission check, and the Jira writes.
import api, { fetch, route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { randomBytes } from 'node:crypto';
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
/** The custom entity with one row per issue: when its run was last kept, indexed newest first for the dashboard and
    "Seen before" (storedRuns in src/dashboard-page.js; declared in manifest.yml). */
export const RUN_TIMES = 'run-times';
/** A run's time as RUN_TIMES keeps it: whole seconds, since Forge's `integer` attribute is 32-bit and a time in ms does
    not fit (Forge refuses it: INCORRECT_PROPERTY_TYPE). ponytail: fits until 2038; a `float` attribute then. */
export const timeRow = (updatedAt) => ({ updatedAt: Math.floor((updatedAt ?? 0) / 1000) });
/** Keep an issue's run, and its time in RUN_TIMES, in one transaction. Only writes that change `updatedAt` go through
    here: the team's word, a fix check, a review or a rollback request keep the time their run was kept, and its place. */
export const saveRun = (issueKey, run) => kvs.transact()
  .set(runKey(issueKey), run)
  .set(issueKey, timeRow(run.updatedAt), { entityName: RUN_TIMES })
  .execute();
/** Add `patch` to an issue's run as it is in storage now, read again just before the write: a step that took seconds
    (a work item filed, a page written) then never writes its older copy of the run over what another step kept
    meanwhile. Null, and nothing written, when the run it was for (`requestId`) has been replaced by a newer one. */
export const patchRun = (issueKey, requestId, patch) => replaceRun(issueKey, requestId, (now) => ({ ...now, ...patch }));

/** What tells one kept copy of a run from another: each write here gives the run a new `rev`, and the consumer's and a
    new run's saves a new `updatedAt` or `requestId`, and the hourly sweep its `sweptAt`. */
const keptAs = (run) => `${run?.requestId}|${run?.updatedAt}|${run?.rev}|${run?.sweptAt}`;
const REPLACE_TRIES = 4;

/** The stored run as `change` makes it from what is stored now, for the same request: null, and nothing written, when
    there is none, a newer run took over, or `change` gives null. The write hands back what it replaced: when another
    step kept the run between this read and this write, `change` is made again on what that step kept, so neither
    write is lost (a newer run found that way is put back). `change` must be pure: it can run more than once. */
export async function replaceRun(issueKey, requestId, change) {
  let base = await readRun(issueKey);
  let expected = base;
  for (let tries = 0; tries < REPLACE_TRIES; tries += 1) {
    const ours = base?.requestId === requestId;
    const next = ours ? change(base) : null;
    if (next == null && base === expected) return null; // nothing written yet: nothing to put back
    const write = next == null ? base : { ...next, rev: randomBytes(6).toString('hex') };
    const replaced = (await kvs.set(runKey(issueKey), write, { keyPolicy: 'OVERRIDE', returnValue: 'PREVIOUS' }))?.value ?? null;
    if (keptAs(replaced) === keptAs(expected)) return next == null ? null : write;
    base = replaced; // another step kept the run meanwhile: make this change again on what it kept
    expected = write;
  }
  console.error('sherlog run kept by other steps on every try', issueKey);
  return null;
}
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

/** A JSON document as the multipart form Jira's attachments endpoint takes, in a "file" part: `body` and `headers`
    for requestJira, which takes a string body, so the form is written out here. */
export function attachmentForm(doc, name) {
  const boundary = `sherlog-${randomBytes(16).toString('hex')}`;
  const body = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/json\r\n\r\n`
    + `${JSON.stringify(doc)}\r\n--${boundary}--\r\n`;
  return { body, headers: { Accept: 'application/json', 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'X-Atlassian-Token': 'no-check' } };
}

/** One paragraph of plain text, as a comment's body. */
export const oneLine = (text) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

// --- the team's monitoring store, kept by a Jira admin on the settings page ------------------------------------

export const SOURCE_KEY = 'source';
/** When the resolve gate last ran, on which work item and what it decided: settings shows it as "seen working". */
export const GATE_SEEN_KEY = 'gate:seen';
/** The deploy guard's {secretAt, failsClosed}: when its secret was made, and whether it holds a deploy it could not check. */
export const GUARD_KEY = 'deploy-guard';

const CLAIM_MS = 30 * 1000; // a claim left by a click that died (a resolver has 25 s) is not one any more
const CLAIM_WAIT_MS = 500;
const CLAIM_WAITS = 16;

/** One click's work at a time on what a run keeps once (a rollback request, a review). Several people open an
    incident in its first minutes, and each sees the button: the work is claimed in one storage step that hands back
    the claim it replaced, so one of them does it and the others get what that one kept (`kept()` reads it off the
    run, null while there is none), or the error `busy` when it never comes. */
export async function oneAtATime(claimKey, requestId, kept, work, busy) {
  const claimed = await kvs.set(claimKey, { requestId, at: Date.now() }, { keyPolicy: 'OVERRIDE', returnValue: 'PREVIOUS' });
  if (claimed?.value && claimed.value.requestId === requestId && Date.now() - claimed.value.at < CLAIM_MS) {
    for (let waits = 0; waits < CLAIM_WAITS; waits += 1) {
      await new Promise((resolve) => { setTimeout(resolve, CLAIM_WAIT_MS); });
      const got = await kept();
      if (got) return got;
    }
    return { error: busy };
  }
  try {
    // the other click may have kept its work, and let its claim go, between this click's read and its claim
    return (await kept()) ?? await work();
  } finally {
    await kvs.delete(claimKey).catch((err) => console.error('sherlog claim not released', claimKey, err));
  }
}
export const TOKEN_KEY = 'source-token';
export const LOKI_TOKEN_KEY = 'logs-token'; // the optional Loki's own token, also a Forge secret
/** Where Forge keeps Datadog's API key and application key, each a Forge secret: their names, not the keys. */
export const DATADOG_KEY_NAMES = { api: 'datadog-api-key', app: 'datadog-application-key' };
export const NOT_CONNECTED = 'Connect your monitoring first: a Jira admin can add it in Jira settings, Apps, Sherlog settings.';

/** Datadog's two keys as kept, {api, app}, each undefined when none is. */
export const datadogKeys = async () => ({ api: await kvs.getSecret(DATADOG_KEY_NAMES.api), app: await kvs.getSecret(DATADOG_KEY_NAMES.app) });

/** The connected store as kept, its token and its Loki's (or Datadog's keys), or null when none is connected. */
export async function connectedStore() {
  const kept = await kvs.get(SOURCE_KEY);
  if (!kept?.url) return null;
  if (kept.datadog) return { store: kept, token: null, keys: await datadogKeys(), lokiToken: null };
  return { store: kept, token: kept.demo ? null : await kvs.getSecret(TOKEN_KEY), lokiToken: kept.loki ? await kvs.getSecret(LOKI_TOKEN_KEY) : null };
}

/** Sherlog's demo store, as a connected store: no token, and its outage's truth is known. */
export const DEMO_STORE = { store: { url: DEMO_URL, demo: true }, token: null };

/** The words of a failed read, by what was read: its name in logs, and each reason a person can act on. */
const STORE_WORDS = {
  log: 'store',
  unreachable: 'Sherlog could not reach your monitoring store. A Jira admin saves it in Sherlog settings and approves the '
    + 'connection Atlassian asks about; the store must be reachable from the internet.',
  tooLarge: "Your store's answer is too large for one 10-minute window.",
  answered: 'Your monitoring store answered',
  notJson: 'Your monitoring store did not answer with JSON: give the base URL of its Prometheus API.',
};
const LOKI_WORDS = {
  log: 'loki',
  unreachable: 'Sherlog could not reach Loki. A Jira admin saves its URL in Sherlog settings and approves the connection '
    + 'Atlassian asks about; Loki must be reachable from the internet.',
  tooLarge: "Loki's answer for one service is too large: narrow its LogQL in Sherlog settings.",
  answered: 'Loki answered',
  notJson: "Loki did not answer with JSON: give Loki's base URL in Sherlog settings.",
  quotes400: true, // Loki says what is wrong with the LogQL in plain text
};
const MAX_QUOTED_CHARS = 200;

/** Why a store or Loki refused: its token, or for Loki the LogQL, in its own words. */
const tokenWhy = (res, text, words) => ([401, 403].includes(res.status) ? ': check its token in Sherlog settings'
  : res.status === 400 && words.quotes400 && text.trim() ? `: ${text.trim().slice(0, MAX_QUOTED_CHARS)}` : '');

/** Datadog's {"errors": [...]}, joined, or its text when that is not it. */
function datadogErrors(text) {
  try {
    const { errors } = JSON.parse(text);
    if (Array.isArray(errors) && errors.length) return errors.map(String).join('; ');
  } catch {
    // not JSON: its text is quoted as it is
  }
  return text.trim();
}

/** Why Datadog refused (src/datadog.js): each status a person can act on, in words. */
function datadogWhy(res, text) {
  if ([401, 403].includes(res.status)) {
    return ': check the API key and the application key in Sherlog settings, that both are from this Datadog site, and that '
      + 'the application key may query timeseries (timeseries_query)';
  }
  if (res.status === 429) {
    // the reset is tested with an anchored, at most six-digit pattern: linear time whatever the header holds
    // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
    const reset = String(res.headers?.get?.('X-RateLimit-Reset'));
    return `: its rate limit for metric queries is used up${/^\d{1,6}$/.test(reset) ? `, and resets in ${reset} s` : ' for now, so try again in a few minutes'}`;
  }
  if (res.status >= 500) return ': Datadog could not answer just now, so try again in a minute';
  const said = res.status === 400 ? datadogErrors(text).slice(0, MAX_QUOTED_CHARS) : '';
  return said ? `: ${said}` : '';
}
const DATADOG_WORDS = {
  log: 'datadog',
  unreachable: "Sherlog could not reach Datadog's API. A Jira admin saves the Datadog site in Sherlog settings and approves the "
    + 'connection Atlassian asks about.',
  tooLarge: "Datadog's answer is too large for one 10-minute window: narrow the queries' {*} in Sherlog settings, such as {env:prod}.",
  answered: 'Datadog answered',
  notJson: 'Datadog did not answer with JSON: check the Datadog site in Sherlog settings.',
  why: datadogWhy,
};

/** GET one URL straight from Atlassian, with these headers (a token, or Datadog's keys); a failure throws a SherlogError
    in `words`. The Forge-only edition reads nothing over the internet, the store's, Loki's or Datadog's. */
async function getJson(url, headers, words) {
  if (noEgress()) throw new SherlogError(NO_STORE);
  let res;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json', ...headers } });
  } catch (err) {
    console.error(`sherlog ${words.log} fetch failed`, err?.message);
    throw new SherlogError(words.unreachable);
  }
  const text = await res.text();
  if (text.length > MAX_ANSWER_CHARS) throw new SherlogError(words.tooLarge);
  if (!res.ok) throw new SherlogError(`${words.answered} ${res.status}${(words.why ?? tokenWhy)(res, text, words)}.`);
  try {
    return JSON.parse(text);
  } catch {
    throw new SherlogError(words.notJson);
  }
}

/** GET one query_range URL from the store, straight from Atlassian, with the store's token if it has one. */
export const storeGet = (token) => async (url) => {
  // the demo store is bundled in the app (src/demo-store.js): answered here, its outage in progress now
  if (url.startsWith(`${DEMO_URL}/`)) return demoGet(Date.now() / 1000)(url);
  return getJson(url, authHeader(token), STORE_WORDS);
};

/** GET one Loki query_range URL, straight from Atlassian, with Loki's own token if it has one (src/loki.js). */
export const lokiGet = (token) => (url) => getJson(url, authHeader(token), LOKI_WORDS);

/** GET one Datadog API URL, straight from Atlassian, with its two keys as Datadog's headers (src/datadog.js). */
export const datadogGet = (keys) => (url) => getJson(url, { 'DD-API-KEY': keys.api ?? '', 'DD-APPLICATION-KEY': keys.app ?? '' }, DATADOG_WORDS);

/** The GET a connected store is read with (connectedStore): Datadog's with its keys, else the store's with its token.
    @param {{ store: any, token?: any, keys?: any }} connected */
export const getOf = ({ store, token, keys }) => (store.datadog ? datadogGet(keys) : storeGet(token));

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
export const REPLACED = 'A newer investigation has replaced the one on this panel. Reload the page to see it.';
/** forEditors, and only on the run the person is looking at: the panel sends the run it shows (`shown`), and what
    they do to it is refused once a newer run has taken its place. A caller that names no run is not checked. */
export const forShownRun = (field, fn) => forEditors(field, async (req) => {
  const shown = req.payload?.shown;
  if (shown && (await readRun(issueKeyOf(req.context)))?.requestId !== shown) return { [field]: REPLACED };
  return fn(req);
});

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
