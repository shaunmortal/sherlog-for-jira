// The dashboard's resolver: the newest stored runs on the site that the viewer can see in Jira, newest first. And the
// dashboard gadget's (jira:dashboardGadget, src/frontend/gadget.jsx): the same runs' figures, for one project or all,
// and the projects to pick from in its edit view.
import api, { route } from '@forge/api';
import { kvs, Sort, WhereConditions } from '@forge/kvs';
import { gadgetOf, slim } from './dashboard.js';
import { isProjectKey } from './demo.js';
import { projectsResolver } from './demo-incident.js';
import { RUN_TIMES, json, runKey, timeRow } from './shared.js';

const MAX_DASHBOARD_RUNS = 300;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const JQL_BATCH = 50;
const PAGE = 100; // the most rows one storage query returns
const BATCH = 25; // the most keys one batch read or write of storage takes
const BY_TIME = 'by-time'; // RUN_TIMES's index on `updatedAt` (manifest.yml)
const FILLED_KEY = 'run-times:filled'; // set once the runs kept before RUN_TIMES existed have their rows
// ponytail: the runs kept before RUN_TIMES existed get their rows once, on the first read after the update, up to
// this many; a site that had kept more lists only those of them (each run kept since writes its own row)
const MAX_FILLED_ONCE = 2000;

/** `items` in slices of `size`. */
export const slices = (items, size) => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

/** Log what storage could not do in a batch, rather than lose it silently. */
function logFailed(what, result) {
  if (result.failedKeys.length) console.error(`sherlog ${what}`, result.failedKeys.map((f) => `${f.key}: ${f.error.code}`));
}

/** Give each run kept before RUN_TIMES existed its row, once: at most MAX_FILLED_ONCE runs, in key order. */
async function fillOlderRuns() {
  if (await kvs.get(FILLED_KEY)) return;
  let cursor;
  let read = 0;
  do {
    let query = kvs.query().where('key', WhereConditions.beginsWith(runKey(''))).limit(PAGE);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    const rows = page.results.map((r) => ({ entityName: RUN_TIMES, key: r.key.slice(runKey('').length),
      value: timeRow(r.value.updatedAt) }));
    for (const slice of slices(rows, BATCH)) logFailed('run times not kept', await kvs.batchSet(slice));
    read += page.results.length;
    cursor = page.nextCursor;
  } while (cursor && read < MAX_FILLED_ONCE);
  await kvs.set(FILLED_KEY, { at: Date.now(), runs: read });
}

/** The newest MAX_DASHBOARD_RUNS runs on the site, newest first, slimmed to what the dashboard shows. RUN_TIMES's
    index gives the issues newest first, so whatever the site's size this reads at most 3 pages of it and 12 batch
    reads of 25 runs (the first read after the update also fills the index once: fillOlderRuns). A run storage could
    not read is logged and left out; with `whole`, that is thrown instead: the deploy guard must not take a run it
    could not read for no run at all. */
export async function storedRuns({ whole = false } = {}) {
  await fillOlderRuns();
  const issues = [];
  let cursor;
  do {
    let query = kvs.entity(RUN_TIMES).query().index(BY_TIME).sort(Sort.DESC).limit(PAGE);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    issues.push(...page.results.map((r) => r.key));
    cursor = page.nextCursor;
  } while (cursor && issues.length < MAX_DASHBOARD_RUNS);
  // whole pages of PAGE, so at most MAX_DASHBOARD_RUNS
  const read = await Promise.all(slices(issues, BATCH).map((keys) => kvs.batchGet(keys.map((key) => ({ key: runKey(key) })))));
  read.forEach((r) => logFailed('runs not read', r));
  const unread = read.reduce((n, r) => n + r.failedKeys.length, 0);
  if (whole && unread) throw new Error(`${unread} ${unread === 1 ? 'run' : 'runs'} could not be read`);
  // a row whose run is gone is skipped; the run's own time orders them, should a row lag behind it
  return read.flatMap((r) => r.successfulKeys).filter((r) => r.value).map((r) => slim(r.key, r.value))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Whether Jira has a work item in a status that is not Done-category: one whose status Jira does not give may be
    open. The deploy guard's check (src/deploy-guard.js), and the gadget's. */
export const isOpen = (issue) => issue.fields?.status?.statusCategory?.key !== 'done';

/** The issues among `keys` the person can see, with their summaries, when each was created (ms, or null) and whether
    it is open (isOpen): Jira's own search, run as them. */
export async function visibleIssues(keys) {
  const seen = new Map();
  const safe = keys.filter((k) => ISSUE_KEY.test(k));
  for (let i = 0; i < safe.length; i += JQL_BATCH) {
    const jql = `key in (${safe.slice(i, i + JQL_BATCH).join(',')})`;
    const res = await api.asUser().requestJira(route`/rest/api/3/search/jql?jql=${jql}&fields=summary,created,status&maxResults=${JQL_BATCH}`, { headers: json });
    if (!res.ok) throw new Error(`Jira search answered ${res.status}`);
    for (const issue of (await res.json()).issues || []) {
      const created = Date.parse(issue.fields?.created);
      seen.set(issue.key, { summary: (issue.fields?.summary || '').trim(), created: Number.isNaN(created) ? null : created, open: isOpen(issue) });
    }
  }
  return seen;
}

/** The newest stored runs (storedRuns) on issues the person can see, each with what Jira said of its issue. */
async function visibleRuns() {
  const runs = await storedRuns();
  const visible = await visibleIssues(runs.map((r) => r.issueKey));
  return runs.filter((r) => visible.has(r.issueKey)).map((r) => ({ ...r, ...visible.get(r.issueKey) }));
}

const UNREAD = 'Sherlog could not read its investigations right now. Try again in a minute.';

export function defineDashboard(resolver) {
  resolver.define('dashboard', async () => {
    try {
      return { runs: await visibleRuns() };
    } catch (err) {
      console.error('sherlog dashboard failed', err);
      return { error: UNREAD };
    }
  });
  // the gadget: its project (from its configuration, null for every project) checked, then the dashboard's runs in it
  resolver.define('gadget', async ({ payload }) => {
    const project = payload?.project ?? null;
    if (project !== null && !isProjectKey(project)) return { error: 'This gadget names no project Jira has. Edit it to pick one.' };
    try {
      const runs = (await visibleRuns()).filter((r) => !project || r.issueKey.startsWith(`${project}-`));
      return { project, ...gadgetOf(runs) };
    } catch (err) {
      console.error('sherlog gadget failed', err);
      return { error: UNREAD };
    }
  });
  resolver.define('gadget:projects', projectsResolver('view'));
}
