// The dashboard's resolver: every stored run on the site that the viewer can see in Jira, newest first.
import api, { route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import { slim } from './dashboard.js';
import { json } from './shared.js';

const MAX_DASHBOARD_RUNS = 300;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const JQL_BATCH = 50;

/** Every stored run on the site, newest first, slimmed to what the dashboard shows. */
export async function storedRuns() {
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
export async function visibleIssues(keys) {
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

export function defineDashboard(resolver) {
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
}
