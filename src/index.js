// Sherlog for Jira: the issue panel's resolver, the queue consumer that runs a Sherlog investigation to the end, and
// the Rovo agent's actions. Long work never runs in a resolver (25 s): the panel queues it, the consumer (up to
// 900 s) drives it, and both the panel and Rovo read its progress from the app's storage.
import Resolver from '@forge/resolver';
import api, { fetch, route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import { InvocationError, InvocationErrorCode, Queue } from '@forge/events';
import { chat } from '@forge/llm';
import { makeClient, SherlogError } from './sherlog.js';
import { checkStore, runDrill, runLocal, runStore, storeGraph, verifyStoreFix } from './run.js';
import { LlmUnavailable } from './engine/agent.js';
import { graphMissing } from './callgraph.js';
import SAMPLE from './samples/checkout-outage.js';
import { countRun } from './limits.js';
import { fixLine, toAdf, toPirAdf, toRollbackAdf, toText, whyNot } from './report.js';
import { FORMAT, MAX_ATTACHMENT_BYTES, cloudIdOf, maybeTelemetry } from './auto.js';
import { issueFor } from './access.js';
import { asSpaces, pickSpace } from './confluence.js';
import { cleanFeedback } from './feedback.js';
import { storeLabels } from './labels.js';
import { propertyOf, slim } from './dashboard.js';
import { canRequestRollback, incidentInSummary, isDoneStatus, moveId, movedToDone, pickWorkType, rollbackRecordKey } from './rollback.js';
import { withAfter } from './evidence.js';
import { DEMO_URL, authHeader, cleanSettings, windowEnd } from './settings.js';
import { DEMO_SUMMARY, demoFields, demoWorkType, isDemoRun, isProjectKey, isRealIncident } from './demo.js';
import { demoGet, demoTruth, verifyDemoFix } from './demo-store.js';
import { MIN_REASON, checkResolve, cleanReason, needsFixCheck, signedOff, signoffKey } from './gate.js';

const MAX_MINUTES_AGO = 23 * 60; // Sherlog reads a store back at most a day

const queue = new Queue({ key: 'sherlog-runs' });
class Superseded extends Error {}
const STALE_MS = 8 * 60 * 1000; // a run with no progress for this long has stopped
const JOB_RETRIES = 3; // tries again later while Atlassian's Claude is busy, then gives up plainly
const KINDS = new Set(['drill', 'moriarty', 'upload', 'sample', 'monitoring']);
// investigated inside Atlassian on Atlassian-hosted Claude, billed to the app's developer: each site has a share
const LOCAL_KINDS = new Set(['upload', 'sample', 'monitoring']);
const USAGE_KEY = 'usage';
const MAX_ANSWER_CHARS = 5_000_000; // one query's answer; ten minutes of a few dozen series is far less
const clock = { now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };

const runKey = (issueKey) => `run:${issueKey}`;
const readRun = async (issueKey) => (await kvs.get(runKey(issueKey))) ?? null;
const busy = (run) => run && !['done', 'failed'].includes(run.phase) && Date.now() - (run.updatedAt || 0) < STALE_MS;
const sherlog = (cloudId) => makeClient({ fetch, key: process.env.SHERLOG_PARTNER_KEY, site: cloudId });

/** The issue's JSON attachments small enough to investigate (sherlog-incident/1 documents). */
async function jsonAttachments(issueKey) {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=attachment`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`Jira answered ${res.status} for ${issueKey}.`);
  const { fields } = await res.json();
  return (fields?.attachment || [])
    .filter((a) => a.filename.toLowerCase().endsWith('.json') && a.size <= MAX_ATTACHMENT_BYTES)
    .map((a) => ({ id: String(a.id), filename: a.filename, size: a.size }));
}

async function readAttachment(id) {
  const res = await api.asApp().requestJira(route`/rest/api/3/attachment/content/${id}?redirect=false`);
  if (!res.ok) throw new SherlogError(`Could not read the attachment (Jira answered ${res.status}).`);
  try {
    return JSON.parse(await res.text());
  } catch {
    throw new SherlogError('The attachment is not valid JSON: it should be a sherlog-incident/1 document.');
  }
}

/** An internal comment (never shown to JSM customers) with the verdict and its proof. */
async function addComment(issueKey, state) {
  return postInternal(issueKey, toAdf(state));
}

/** An internal comment (never shown to JSM customers) with any ADF body. */
async function postInternal(issueKey, body) {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body, properties: [{ key: 'sd.public.comment', value: { internal: true } }] }),
  });
  if (!res.ok) throw new Error(`Jira refused the comment (${res.status}).`);
}

/** Check a request from the panel or Rovo before it is queued: only known kinds and plain values go through.
    @returns {{ kind: string, end?: number, demoStore?: boolean, service?: string, fault?: string, attachmentId?: string }} */
function cleanRequest(request) {
  const kind = request?.kind;
  if (!KINDS.has(kind)) throw new SherlogError('Unknown kind of run.');
  if (kind === 'drill' && !(typeof request.service === 'string' && typeof request.fault === 'string')) {
    throw new SherlogError('Pick a service and a fault for the drill.');
  }
  if (kind === 'upload' && !/^\d+$/.test(String(request.attachmentId || ''))) throw new SherlogError('Pick an attachment.');
  // `demoStore`: read Sherlog's demo store whatever the site has connected (a demo incident's own run)
  if (kind === 'monitoring') return { kind, end: momentOf(request.end), ...(request.demoStore === true ? { demoStore: true } : {}) };
  return kind === 'drill' ? { kind, service: request.service, fault: request.fault }
    : kind === 'upload' ? { kind, attachmentId: String(request.attachmentId) } : { kind };
}

const DAY_SECONDS = 24 * 3600;
/** The moment to investigate, in unix seconds: the one asked for if it is within the last day, else now. */
function momentOf(end) {
  const now = Date.now() / 1000;
  return Number.isFinite(end) && end > now - DAY_SECONDS && end <= now + 60 ? end : now;
}

// --- the team's monitoring store, kept by a Jira admin on the settings page ------------------------------------

const SOURCE_KEY = 'source';
const TOKEN_KEY = 'source-token';
const NOT_CONNECTED = 'Connect your monitoring first: a Jira admin can add it in Jira settings, Apps, Sherlog settings.';

/** The connected store as kept, and its token, or null when none is connected. */
async function connectedStore() {
  const kept = await kvs.get(SOURCE_KEY);
  if (!kept?.url) return null;
  return { store: kept, token: kept.demo ? null : await kvs.getSecret(TOKEN_KEY) };
}

/** Sherlog's demo store, as a connected store: no token, and its outage's truth is known. */
const DEMO_STORE = { store: { url: DEMO_URL, demo: true }, token: null };

/** GET one query_range URL from the store, straight from Atlassian, with the store's token if it has one. */
const storeGet = (token) => async (url) => {
  // the demo store is bundled in the app (src/demo-store.js): answered here, its outage in progress now
  if (url.startsWith(`${DEMO_URL}/`)) return demoGet(Date.now() / 1000)(url);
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

/** Whether the person asking holds a Jira permission: on the site, or on one work item (`issueKey`) or project
    (`projectKey`). Jira's own answer, asked as them.
    @param {string} permission @param {Record<string, string>} [on] */
async function holds(permission, on = {}) {
  const query = new URLSearchParams({ ...on, permissions: permission });
  const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?${query}`, { headers: json });
  return res.ok && !!(await res.json())?.permissions?.[permission]?.havePermission;
}

/** Whether the person asking is a Jira admin: settings are theirs alone, whatever page sent the request. */
const isAdmin = () => holds('ADMINISTER');

/** Why Sherlog will not write about this work item for the person asking, or null when they may edit it in Jira.
    The app itself could write anywhere, so the panel and Rovo ask this before anything is written. */
async function editRefusal(issueKey) {
  try {
    if (await holds('EDIT_ISSUES', { issueKey })) return null;
  } catch (err) {
    console.error('sherlog permission check failed', issueKey, err);
    return `Sherlog could not check your permission on ${issueKey}. Try again in a minute.`;
  }
  return `Only people who can edit ${issueKey} in Jira can do this. Ask a Jira admin for the Edit work items permission.`;
}

const cantCreate = (project) => `You can't create work items in ${project}. Pick a project where you can.`;

/** Best effort: the verdict as a JQL-searchable issue property. A failure is logged and never fails the run. */
async function indexVerdict(issueKey, run) {
  try {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/properties/sherlog.verdict`, {
      method: 'PUT', headers: json, body: JSON.stringify(propertyOf(run)),
    });
    if (!res.ok) console.log('sherlog verdict property refused', issueKey, res.status);
  } catch (err) {
    console.log('sherlog verdict property failed', issueKey, err?.message ?? err);
  }
}

const MAX_HISTORY = 5;
const historyKey = (issueKey) => `history:${issueKey}`;

/** Keep a finished run before a new one takes its place: its verdict, proof, the team's word and its links stay
    readable under "Earlier runs", so trying Sherlog on an issue never loses what was found there before. */
async function archive(issueKey, run) {
  if (!run || !['done', 'failed'].includes(run.phase)) return;
  const earlier = (await kvs.get(historyKey(issueKey))) || [];
  await kvs.set(historyKey(issueKey), [slim(runKey(issueKey), run), ...earlier].slice(0, MAX_HISTORY));
}

/** The work item's type and labels, read once as the app: enough to tell a real incident. */
async function typeAndLabels(issueKey) {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=issuetype,labels`, { headers: json });
  if (!res.ok) throw new SherlogError(`Jira answered ${res.status} for ${issueKey}.`);
  return (await res.json()).fields || {};
}

const NOT_ON_INCIDENTS = 'Demos never run on a real incident, so its record stays clean. Try it on a demo incident '
  + 'instead: Create a demo incident, in Apps → Sherlog.';

async function start(issueKey, cloudId, request, by) {
  const current = await readRun(issueKey);
  if (busy(current)) return { ...current, refused: 'Sherlog is already working on this issue.' };
  const clean = cleanRequest(request);
  // from the panel or Rovo alike: a demo would replace the incident's run and comment about the demo shop on it
  if (isDemoRun(clean) && isRealIncident(await typeAndLabels(issueKey))) return { ...(current ?? {}), refused: NOT_ON_INCIDENTS };
  if (LOCAL_KINDS.has(clean.kind)) {
    // ponytail: read-then-write, may undercount a burst. @forge/kvs 2.1.3 puts conditions on a transaction only for a
    // custom entity: a `usage` entity (declared in the manifest) set on the condition that it is unchanged, if that shows
    const counted = countRun(await kvs.get(USAGE_KEY), new Date());
    if (counted.refused) return { ...(current ?? {}), refused: counted.refused };
    await kvs.set(USAGE_KEY, counted.usage);
  }
  // two starts in the same instant can both get here and both queue: the queue runs one work item's jobs one at a
  // time (the concurrency key), and the consumer's requestId check lets only the run kept in storage go on
  await archive(issueKey, current);
  const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const queued = { phase: 'queued', kind: clean.kind, requestId, by, startedAt: Date.now(), updatedAt: Date.now(),
    ...(clean.demoStore ? { demo: true } : {}) };
  await kvs.set(runKey(issueKey), queued);
  await queue.push({ body: { issueKey, cloudId, requestId, request: clean }, concurrency: { key: issueKey, limit: 1 } });
  return queued;
}

const resolver = new Resolver();
const issueKeyOf = (context) => context?.extension?.issue?.key;

resolver.define('get', async ({ context }) => readRun(issueKeyOf(context)));
resolver.define('attachments', async ({ context }) => jsonAttachments(issueKeyOf(context)));
resolver.define('meta', async ({ context }) => {
  const meta = await sherlog(context.cloudId).meta();
  return { labOn: !!meta?.real?.enabled, services: meta?.real?.services || [], faults: Object.keys(meta?.faults || {}) };
});
/** A panel resolver that writes for the person asking: it runs only when they may edit the work item, else it
    answers the refusal in the field the panel shows (`refused` or `error`). */
const forEditors = (field, fn) => async (req) => {
  const refusal = await editRefusal(issueKeyOf(req.context));
  return refusal ? { [field]: refusal } : fn(req);
};

resolver.define('start', forEditors('refused', async ({ payload, context }) => {
  try {
    return await start(issueKeyOf(context), context.cloudId, payload, 'person');
  } catch (err) {
    return { refused: err.message };
  }
}));
// the panel asks here rather than trusting its own context for the work type and labels
resolver.define('realIncident', async ({ context }) => ({ real: isRealIncident(await typeAndLabels(issueKeyOf(context))) }));

// --- "Create a demo incident": the whole loop on a practice incident, with no store connected and no admin -------

/** File a practice incident as the person, then investigate it by itself from Sherlog's demo store. */
async function createDemo(project, cloudId) {
  if (!isProjectKey(project)) return { error: 'Pick a project.' };
  if (!(await holds('CREATE_ISSUES', { projectKey: project }))) return { error: cantCreate(project) };
  const limited = countRun(await kvs.get(USAGE_KEY), new Date()).refused; // refuse before filing a work item with no run
  if (limited) return { error: limited };
  const user = api.asUser();
  const meta = await user.requestJira(route`/rest/api/3/issue/createmeta/${project}/issuetypes`, { headers: json });
  const types = meta.ok ? ((await meta.json()).issueTypes || []) : [];
  const fileAs = (pick) => user.requestJira(route`/rest/api/3/issue`, {
    method: 'POST', headers: json, body: JSON.stringify({ fields: demoFields(project, pick) }),
  });
  let pick = demoWorkType(types);
  if (!pick) return { error: cantCreate(project) };
  let made = await fileAs(pick);
  if (!made.ok && /incident/i.test(pick.type.name)) { // an Incident with required fields of its own: a Task labelled incident
    pick = demoWorkType(types, { skipIncident: true });
    if (pick) made = await fileAs(pick);
  }
  if (!made.ok) {
    const said = await made.json().catch(() => ({}));
    const why = [...(said.errorMessages || []), ...Object.values(said.errors || {})].join(' ');
    return { error: `Jira refused the demo incident (${made.status})${why ? `: ${why}` : '.'}` };
  }
  const { key } = await made.json();
  // investigated by itself, as a new incident is on a site with its monitoring connected
  let refused;
  try {
    refused = (await start(key, cloudId, { kind: 'monitoring', demoStore: true, end: Date.now() / 1000 }, 'automation')).refused;
  } catch (err) { // the work item exists: say so, and why its run did not start
    console.error('sherlog demo run not started', key, err);
    refused = err instanceof SherlogError ? err.message : 'Sherlog could not start on it. Try again in a minute.';
  }
  return { key, summary: DEMO_SUMMARY, ...(refused ? { refused } : {}) };
}

resolver.define('demo:create', async ({ payload, context }) => {
  // from the dashboard, the project picked; from a panel, that work item's project
  const project = payload?.project || context?.extension?.project?.key || issueKeyOf(context)?.replace(/-\d+$/, '');
  try {
    return await createDemo(project, context.cloudId);
  } catch (err) {
    console.error('sherlog demo incident failed', err);
    return { error: err instanceof SherlogError ? err.message : 'The demo incident could not be created. Try again in a minute.' };
  }
});
resolver.define('demo:projects', async () => {
  try {
    // ponytail: the first 50 projects by name; a search box if sites with more need it
    const res = await api.asUser().requestJira(route`/rest/api/3/project/search?action=create&orderBy=name&maxResults=50`, { headers: json });
    if (!res.ok) return { error: `Jira answered ${res.status} for your projects.` };
    return { projects: ((await res.json()).values || []).map((p) => ({ label: `${p.name} (${p.key})`, value: p.key })) };
  } catch (err) {
    console.error('sherlog projects failed', err);
    return { error: 'Your projects could not be read. Try again in a minute.' };
  }
});

// --- the post-incident review in Confluence (optional: the app must also be installed in Confluence) -------------

const NOT_IN_CONFLUENCE = 'Install Sherlog in Confluence on this site, and the review can be written there.';
const json = { Accept: 'application/json', 'Content-Type': 'application/json' };

/** The Confluence spaces the person can see, or an error to show them. */
async function listSpaces() {
  try {
    const res = await api.asUser().requestConfluence(route`/wiki/api/v2/spaces?limit=25&status=current`, { headers: json });
    if (!res.ok) return { error: [401, 403, 404].includes(res.status) ? NOT_IN_CONFLUENCE : `Confluence answered ${res.status}.` };
    return { spaces: asSpaces((await res.json()).results) };
  } catch (err) {
    console.error('sherlog spaces failed', err);
    return { error: NOT_IN_CONFLUENCE };
  }
}

/** Write the post-incident review into a space, as the person, and link it from the issue; once per run. */
async function writeReview(issueKey, spaceId) {
  const run = await readRun(issueKey);
  if (!run || run.phase !== 'done') return { error: 'Let Sherlog finish an investigation on this issue first.' };
  if (run.pirUrl) return { url: run.pirUrl };
  if (!/^\d+$/.test(String(spaceId || ''))) return { error: 'Pick a Confluence space.' };
  try {
    const found = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary`, { headers: json });
    const issue = { key: issueKey, summary: ((found.ok && (await found.json())?.fields?.summary) || '').trim() };
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const page = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
      method: 'POST', headers: json,
      body: JSON.stringify({
        spaceId: String(spaceId), status: 'current',
        title: `Post-incident review: ${issueKey} ${issue.summary} (${stamp} UTC)`.slice(0, 255),
        body: { representation: 'atlas_doc_format', value: JSON.stringify(toPirAdf(run, issue)) },
      }),
    });
    if (!page.ok) return { error: `Confluence refused the page (${page.status}).` };
    const made = await page.json();
    const url = `${made._links.base}${made._links.webui}`;
    // the review, linked from the incident; a link that fails leaves the page in place
    const linked = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/remotelink`, {
      method: 'POST', headers: json,
      body: JSON.stringify({ globalId: `sherlog-pir=${made.id}`, object: { url, title: `Post-incident review: ${issueKey}` } }),
    });
    if (!linked.ok) console.error('sherlog pir link failed', linked.status);
    await kvs.set(runKey(issueKey), { ...run, pirUrl: url });
    return { url };
  } catch (err) {
    console.error('sherlog pir failed', err);
    return { error: NOT_IN_CONFLUENCE };
  }
}

resolver.define('feedback', forEditors('refused', async ({ payload, context }) => {
  const issueKey = issueKeyOf(context);
  const run = await readRun(issueKey);
  try {
    const next = { ...run, feedback: { ...cleanFeedback(payload, run), at: Date.now() } };
    await kvs.set(runKey(issueKey), next);
    return next;
  } catch (err) {
    return { refused: err.message };
  }
}));
const MAX_DASHBOARD_RUNS = 300;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const JQL_BATCH = 50;

/** Every stored run on the site, newest first, slimmed to what the dashboard shows. */
async function storedRuns() {
  const runs = [];
  let cursor;
  do {
    let query = kvs.query().where('key', WhereConditions.beginsWith('run:')).limit(100);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    runs.push(...page.results.map((r) => slim(r.key, r.value)));
    cursor = page.nextCursor;
  } while (cursor && runs.length < MAX_DASHBOARD_RUNS);
  return runs.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** The issues among `keys` the person can see, with their summaries: Jira's own search, run as them. */
async function visibleIssues(keys) {
  const seen = new Map();
  const safe = keys.filter((k) => ISSUE_KEY.test(k));
  for (let i = 0; i < safe.length; i += JQL_BATCH) {
    const jql = `key in (${safe.slice(i, i + JQL_BATCH).join(',')})`;
    const res = await api.asUser().requestJira(route`/rest/api/3/search/jql?jql=${jql}&fields=summary&maxResults=${JQL_BATCH}`, { headers: json });
    if (!res.ok) throw new Error(`Jira search answered ${res.status}`);
    for (const issue of (await res.json()).issues || []) seen.set(issue.key, (issue.fields?.summary || '').trim());
  }
  return seen;
}

resolver.define('dashboard', async () => {
  try {
    const runs = await storedRuns();
    const visible = await visibleIssues(runs.map((r) => r.issueKey));
    return { runs: runs.filter((r) => visible.has(r.issueKey)).map((r) => ({ ...r, summary: visible.get(r.issueKey) })) };
  } catch (err) {
    console.error('sherlog dashboard failed', err);
    return { error: 'Sherlog could not read its investigations right now. Try again in a minute.' };
  }
});
resolver.define('settings:get', async () => {
  if (!(await isAdmin())) return { error: 'Only a Jira admin can see these settings.' };
  const kept = (await kvs.get(SOURCE_KEY)) || {};
  return { url: kept.url || '', config: kept.config || null, auto: kept.auto !== false, demo: !!kept.demo,
    hasToken: !kept.demo && !!(await kvs.getSecret(TOKEN_KEY)) };
});
resolver.define('settings:save', async ({ payload }) => {
  if (!(await isAdmin())) return { error: 'Only a Jira admin can change these settings.' };
  try {
    const settings = cleanSettings(payload);
    await kvs.set(SOURCE_KEY, settings);
    if (settings.demo || payload?.clearToken) await kvs.deleteSecret(TOKEN_KEY);
    else if (payload?.token) await kvs.setSecret(TOKEN_KEY, String(payload.token));
    return { saved: true, demo: settings.demo };
  } catch (err) {
    return { error: err.message };
  }
});
resolver.define('settings:test', async ({ payload }) => {
  if (!(await isAdmin())) return { error: 'Only a Jira admin can test the store.' };
  try {
    const settings = cleanSettings(payload);
    const token = settings.demo ? null : (payload?.token || (await kvs.getSecret(TOKEN_KEY)));
    const [get, now] = [storeGet(token), Date.now() / 1000];
    if (settings.demo) return await checkStore(settings, now, get);
    // the labels on the series the queries read, for the page's service-label picker, also when the queries fail
    const labels = await storeLabels(settings.url, settings.config.queries, now, get);
    return { ...(await checkStore(settings, now, get).catch((err) => ({ error: err.message }))), labels };
  } catch (err) {
    return { error: err.message };
  }
});
// "Find who calls whom" on the settings page: the call graph the store's own service-graph metrics hold, put into
// the config for the admin to read; nothing is kept until they save
resolver.define('settings:graph', async ({ payload }) => {
  if (!(await isAdmin())) return { error: 'Only a Jira admin can read the store.' };
  try {
    const settings = cleanSettings(payload);
    if (settings.demo) return { why: "Sherlog's demo store needs no call graph in settings: each run finds it in the store." };
    const token = payload?.token || (await kvs.getSecret(TOKEN_KEY));
    const { services, found } = await storeGraph(settings, Date.now() / 1000, storeGet(token));
    if (!found?.calls) return { why: graphMissing(found, services) };
    return { config: { ...settings.config, calls: found.calls }, edges: found.edges, services: found.services, metric: found.metric };
  } catch (err) {
    return { error: err.message };
  }
});
resolver.define('source:status', async () => {
  const kept = await kvs.get(SOURCE_KEY);
  return { connected: !!kept?.url, demo: !!kept?.demo, auto: kept?.auto !== false };
});
/** File a rollback request for the verified answer, as the person, in the incident's project, linked to it. */
async function requestRollback(issueKey) {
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
async function verifyFix(issueKey, auto = null) {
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

/** One paragraph of plain text, as a comment's body. */
const oneLine = (text) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

// a check that ran by itself may have run before the readings settled: say what to do, rather than alarm
const SETTLING = ' Readings can take a few minutes to settle after a rollback: check again in the Sherlog panel on the incident.';

/** Whether a work item is in a done status now, asked as the app. */
async function inDoneStatus(issueKey) {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=status`, { headers: json });
  if (!res.ok) throw new Error(`Jira answered ${res.status} for ${issueKey}.`);
  return isDoneStatus((await res.json()).fields?.status);
}

/** Automatic: when the rollback request Sherlog filed is moved to a done status, the fix is checked as "Verify the
    fix" does, with nobody asking: the result is kept on the incident's run, said on the incident and on the request,
    and indexed for JQL. Any other update is left alone without reading anything, and a work item Sherlog did not
    file after one storage read (two when its summary looks like a request's); the same move delivered again is
    skipped; nothing is thrown. A check that could not run is said on the incident, so nobody waits on it. */
export async function onIssueUpdated(event) {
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
    // the incident's own run must name this request, and a fix already seen to work needs no second check
    if (run?.rollbackKey !== changeKey || run.fixCheck?.cleared) return;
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

resolver.define('verifyFix', forEditors('error', async ({ context }) => {
  try {
    return await verifyFix(issueKeyOf(context));
  } catch (err) {
    console.error('sherlog fix check failed', err);
    return { error: err instanceof SherlogError ? err.message : 'The fix could not be checked. Try again in a minute.' };
  }
}));
resolver.define('rollback', forEditors('error', async ({ context }) => {
  try {
    return await requestRollback(issueKeyOf(context));
  } catch (err) {
    console.error('sherlog rollback request failed', err);
    return { error: 'The request could not be filed. Try again in a minute.' };
  }
}));
resolver.define('history', async ({ context }) => (await kvs.get(historyKey(issueKeyOf(context)))) || []);
resolver.define('spaces', async () => listSpaces());
resolver.define('pir', forEditors('error', async ({ payload, context }) => writeReview(issueKeyOf(context), payload?.spaceId)));

export const handler = resolver.getDefinitions();

/** The queue consumer: one run, start to finish, then the comment. Delivery is at least once, so a repeat of a
    request that already started is ignored. */
/** Atlassian's Claude stayed busy: the same request goes back on the queue (its id lets the redelivery through), in
    60-90 s, then 120-150 s, then 180-210 s, all under STALE_MS. Not counted again against the site's limits. */
async function retryLater(save, current, request, retried, issueKey) {
  const wait = 60 * (retried + 1) + Math.floor(Math.random() * 30);
  try {
    await save({ phase: 'queued', kind: request.kind, startedAt: current.startedAt, retry: { attempt: retried + 2, of: JOB_RETRIES + 1, wait } });
  } catch {
    return console.log('sherlog run superseded', issueKey);
  }
  console.log('sherlog run retries later', issueKey, wait);
  return new InvocationError({ retryAfter: wait, retryReason: InvocationErrorCode.FUNCTION_UPSTREAM_RATE_LIMITED, retryData: { attempt: retried + 1 } });
}

export async function runJob(event) {
  const { issueKey, cloudId, requestId, request } = event.body;
  const current = await readRun(issueKey);
  if (current?.requestId !== requestId || current.phase !== 'queued') {
    console.log('sherlog run skipped (a repeat, or superseded)', issueKey, current?.phase);
    return;
  }
  console.log('sherlog run started', issueKey, request.kind);
  // a run that a newer one replaced (after it went stale) must never write over the newer one
  const save = async (state) => {
    if ((await readRun(issueKey))?.requestId !== requestId) throw new Superseded();
    await kvs.set(runKey(issueKey), { ...state, requestId, by: current.by, updatedAt: Date.now() });
  };
  let final;
  try {
    if (request.kind === 'monitoring') {
      const connected = request.demoStore ? DEMO_STORE : await connectedStore();
      if (!connected) throw new SherlogError(NOT_CONNECTED);
      const { store, token } = connected;
      // the demo store is bundled in the app: read, and its truth told, at the run's moment with no request to any host
      const get = store.demo ? demoGet(request.end) : storeGet(token);
      // started by automation from monitoring: a new incident, so its start is found from the store's alerts
      final = await runStore(store, request.end, chat, get, demoTruth, save, clock, current.by === 'automation');
    } else if (LOCAL_KINDS.has(request.kind)) {
      const doc = request.kind === 'sample' ? structuredClone(SAMPLE) : await readAttachment(request.attachmentId);
      final = await runLocal(doc, chat, save, clock, request.kind);
    } else {
      final = await runDrill(sherlog(cloudId), { service: request.service, fault: request.fault, moriarty: request.kind === 'moriarty' }, save, clock);
    }
  } catch (err) {
    if (err instanceof Superseded) return console.log('sherlog run superseded', issueKey);
    const retried = event.retryContext?.retryCount ?? 0;
    if (err instanceof LlmUnavailable && retried < JOB_RETRIES) return retryLater(save, current, request, retried, issueKey);
    console.error('sherlog run failed', issueKey, request.kind, err instanceof SherlogError ? err.message : err);
    await save({ phase: 'failed', kind: request.kind, error: err instanceof SherlogError ? err.message : 'The run failed.' })
      .catch(() => console.log('sherlog run superseded', issueKey));
    return;
  }
  let commented = true;
  try {
    await addComment(issueKey, final);
  } catch (err) {
    console.error('sherlog comment failed', err);
    commented = false;
  }
  await save(commented ? { ...final, commented: true } : { ...final, commentError: 'The verdict is here, but Jira refused the comment.' })
    .then(() => indexVerdict(issueKey, final))
    .catch(() => console.log('sherlog run superseded', issueKey));
}

/** Automatic: a sherlog-incident/1 file attached to an issue (when it is created, in a comment, or later) starts an
    investigation as if someone had pressed Investigate. Other files, and issues already being worked on, are left
    alone. */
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
    const state = await start(key, cloudIdOf(context), { kind: 'upload', attachmentId: String(attachment.id) }, 'automation');
    console.log('sherlog automatic run', key, state.refused || state.phase);
  } catch (err) {
    console.error('sherlog automatic run not started', err);
  }
}

// --- Rovo actions: answers come only from stored runs, never invented -------------------------------------------

const actionIssue = (payload) => payload?.issueKey || payload?.context?.jira?.issueKey;
const asTheUser = (issueKey) => api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary`, { headers: json });

/** For an action that writes: the work item, if the person asking can see it and may edit it; else a refusal. */
async function issueToEdit(payload) {
  const found = await issueFor(actionIssue(payload), asTheUser);
  const refusal = found.refusal ?? (await editRefusal(found.issueKey));
  return refusal ? { refusal } : found;
}

export async function getVerdict(payload) {
  const { issueKey, refusal } = await issueFor(actionIssue(payload), asTheUser);
  console.log('sherlog action getVerdict', issueKey || 'refused');
  return refusal || toText(await readRun(issueKey));
}

export async function whyNotService(payload) {
  const { issueKey, refusal } = await issueFor(actionIssue(payload), asTheUser);
  console.log('sherlog action whyNotService', issueKey || 'refused');
  return refusal || whyNot(await readRun(issueKey), payload?.service);
}

export async function startDrillAction(payload, context) {
  const { issueKey, refusal } = await issueToEdit(payload);
  console.log('sherlog action startDrillAction', issueKey || 'refused');
  if (refusal) return refusal;
  const cloudId = context?.cloudId || payload?.context?.cloudId || 'rovo';
  let request = { kind: 'moriarty' };
  if (!payload?.moriarty) {
    const meta = await sherlog(cloudId).meta();
    const pick = (list) => list[Math.floor(Math.random() * list.length)];
    request = { kind: 'drill', service: pick(meta?.real?.services || []), fault: pick(Object.keys(meta?.faults || {})) };
  }
  try {
    const state = await start(issueKey, cloudId, request, 'rovo');
    if (state.refused) return state.refused;
  } catch (err) {
    return err.message;
  }
  const what = request.kind === 'moriarty' ? 'Moriarty is choosing what to break' : `breaking ${request.service} with ${request.fault}`;
  return `Started: ${what} on Sherlog's real system. In about two minutes the verified result is posted as an internal comment on ${issueKey}; Sherlog does not message you by itself, so ask "What did Sherlog find?" then.`;
}

export async function sampleAction(payload, context) {
  const { issueKey, refusal } = await issueToEdit(payload);
  console.log('sherlog action sampleAction', issueKey || 'refused');
  if (refusal) return refusal;
  try {
    const state = await start(issueKey, context?.cloudId || payload?.context?.cloudId || 'rovo', { kind: 'sample' }, 'rovo');
    if (state.refused) return state.refused;
  } catch (err) {
    return err.message;
  }
  return `Started: Sherlog is investigating a recorded outage of an online shop (checkout is slow, many services look red) and reports to ${issueKey}. In about a minute the verdict is posted there as an internal comment; Sherlog does not message you by itself, so ask "What did Sherlog find?" then.`;
}

export async function reviewAction(payload) {
  const { issueKey, refusal } = await issueToEdit(payload);
  console.log('sherlog action reviewAction', issueKey || 'refused');
  if (refusal) return refusal;
  const listed = await listSpaces();
  if (listed.error) return listed.error;
  const names = listed.spaces.map((sp) => (sp.key === 'personal' ? sp.name : `${sp.name} (${sp.key})`)).join(', ');
  const space = pickSpace(listed.spaces, payload?.space);
  if (!space) return `Which Confluence space should the review go in? The spaces you can use: ${names || 'none'}.`;
  const made = await writeReview(issueKey, space.id);
  return made.url ? `The post-incident review for ${issueKey} is in ${space.name}: ${made.url} (linked from the issue).` : made.error;
}

/** Automatic: a new incident on a site with its monitoring connected is investigated from the store at once, before
    anyone opens it. Other work items, demo incidents (they start their own run), and sites without a store or with
    automatic runs off, are left alone. */
export async function onIssueCreated(event, context) {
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
  if (!isRealIncident(fields)) return;
  try {
    const state = await start(key, cloudIdOf(context), { kind: 'monitoring', end: Date.now() / 1000 }, 'automation');
    console.log('sherlog automatic monitoring run', key, state.refused || state.phase);
  } catch (err) {
    console.error('sherlog automatic monitoring run not started', err);
  }
}

export async function monitoringAction(payload, context) {
  const { issueKey, refusal } = await issueToEdit(payload);
  console.log('sherlog action monitoringAction', issueKey || 'refused');
  if (refusal) return refusal;
  if (!(await connectedStore())) return NOT_CONNECTED;
  const ago = Number(payload?.startedMinutesAgo);
  const end = Number.isFinite(ago) ? windowEnd(Math.min(ago, MAX_MINUTES_AGO)) : undefined;
  try {
    const state = await start(issueKey, context?.cloudId || payload?.context?.cloudId || 'rovo', { kind: 'monitoring', end }, 'rovo');
    if (state.refused) return state.refused;
  } catch (err) {
    return err.message;
  }
  const window = end ? 'the 10 minutes from 5 minutes before it started' : 'the last 10 minutes';
  return `Started: Sherlog is reading ${window} from your monitoring and investigating them for ${issueKey}. In about a minute the verdict is posted there as an internal comment; Sherlog does not message you by itself, so ask "What did Sherlog find?" then.`;
}

// --- the optional resolve gate: a workflow validator an admin adds to the resolve transition (see src/gate.js) -------

/** Jira's validator: app storage only, never the issue property, which anyone who can edit the issue can change. */
export async function fixGate(args) {
  const issueKey = args?.issue?.key;
  return checkResolve(() => readRun(issueKey), () => kvs.get(signoffKey(issueKey)));
}

/** Resolve without the fix check: the reason is posted on the incident as an internal comment in the person's name,
    so Jira itself records who. The app keeps the name shown on it (never an account ID), the time and the reason,
    for this run only. */
async function signOff(issueKey, text) {
  const reason = cleanReason(text);
  if (!reason) return { error: `Say why in a sentence (at least ${MIN_REASON} characters).` };
  const run = await readRun(issueKey);
  if (!needsFixCheck(run)) return { error: 'Sherlog is not waiting on a fix check for this incident, so there is nothing to sign off.' };
  const said = `Resolved without Sherlog's fix check (Sherlog named ${run.verdict.answer}): ${reason}`;
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST', headers: json,
    body: JSON.stringify({ body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: said }] }] },
      properties: [{ key: 'sd.public.comment', value: { internal: true } }] }),
  });
  if (!res.ok) return { error: `Jira refused the comment (${res.status}), so the sign-off was not saved.` };
  const signoff = { by: (await res.json())?.author?.displayName || null, at: Date.now(), reason, requestId: run.requestId };
  await kvs.set(signoffKey(issueKey), signoff);
  return { signoff };
}

resolver.define('signoff', forEditors('error', async ({ payload, context }) => {
  try {
    return await signOff(issueKeyOf(context), payload?.reason);
  } catch (err) {
    console.error('sherlog sign-off failed', err);
    return { error: 'The sign-off could not be saved. Try again in a minute.' };
  }
}));
resolver.define('signoff:get', async ({ context }) => {
  const issueKey = issueKeyOf(context);
  const [run, signoff] = await Promise.all([readRun(issueKey), kvs.get(signoffKey(issueKey))]);
  return { signoff: signedOff(run, signoff) ? signoff : null };
});
