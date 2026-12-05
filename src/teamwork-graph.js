// The production deploy, and its pull request, behind the root cause: from Atlassian's Teamwork Graph, for a site
// whose code tool (Bitbucket, GitHub or GitLab, connected to Jira) sends deployments to Jira. Asked only as the person
// looking, when they open the panel and when they file the rollback request; never stored, never asked by the
// investigation itself (the queue consumer has no user to ask as). A site without that data gets nothing back, and
// the verdict shows what it showed before: the kube-state-metrics line of src/deploys.js, or none.
//
// What this relies on, quoted from Atlassian's documentation:
// - "The Teamwork Graph API is available through Forge's Preview release phase."
//   https://developer.atlassian.com/platform/teamwork-graph/call-the-teamwork-graph-api/
// - "Calls always run as the current user; Forge apps can't call the Teamwork Graph API as the app."
//   https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/requestTeamworkGraph/
//   (`api.asUser().requestTeamworkGraph(query, variables)` in @forge/api, which POSTs to /graphql/twg)
// - curated queries, each taking `id: ID!`: `jiraWorkItemLinkedExternalDeployments`, "Deployments linked to a work
//   item", and `jiraWorkItemLinkedExternalPullRequests`, "Pull requests linked to a work item". "The `node` on each edge
//   is a union, so you select the concrete type with an inline fragment." "Curated queries cap `first` at 25".
//   "Every row returned is permission-filtered for the authenticated user".
//   https://developer.atlassian.com/platform/teamwork-graph/curated-queries/
// - "Requests need an OAuth token carrying a scope for every object type the field returns, as well as for the object
//   type it starts from": read:graph:issue:jira, read:graph:deployment:external, read:graph:pull-request:external.
//   https://developer.atlassian.com/platform/teamwork-graph/scopes/
// - "Missing or disabled scopes do not produce a deployment or API error: queries succeed but omit unreadable data,
//   which can leave the results empty." (call-the-teamwork-graph-api, above)
// - a work item's ARI: `ari:cloud:jira:{siteId}:issue/{objectId}`
//   https://developer.atlassian.com/platform/teamwork-graph/understanding-aris/
// - the fields asked for: ExternalDeployment's displayName, url, state ("SUCCESSFUL", ...), lastUpdatedAt,
//   environment { type } ("PRODUCTION", ...), pipeline { displayName }; ExternalPullRequest's displayId ("e.g., PR
//   number"), title, url, status ("MERGED", ...), lastUpdatedAt, author (a User, whose one name field is `name`).
//   https://developer.atlassian.com/platform/teamwork-graph/api-reference/object-types/ExternalDeployment/ and
//   .../ExternalPullRequest/, and the schema at https://api.atlassian.com/graphql/twg/schema
// - the work items to start from, by Jira's own search as the person: `deploymentEnvironmentType ~ "production"`
//   ("these do not work for Bamboo deployments"). https://support.atlassian.com/jira-software-cloud/docs/jql-developer-status/
//
// The matching rule, conservative: no match, nothing shown.
// - A deploy counts when it is SUCCESSFUL, to a PRODUCTION environment, and went out in the 30 minutes before the
//   outage began (or the 60 s after it), the window src/deploys.js uses.
// - It is the root cause's when the service's name is a whole word, ignoring case, of the deployment's name, its
//   pipeline's name, or the repository its link points into (github.com/acme/payment/actions/... is `payment`). A
//   word is bounded by anything but a letter, a digit, `-` or `_`: payment matches "Deploy payment" and acme/payment,
//   not payment-api, deploy-payment or payments. The work item's own components, title or other links are not used: a work item can
//   touch several services, and its deploy may be any of them.
// - Its pull request is a MERGED one on the same work item, last updated by the deploy, in the deploy's own
//   repository or one named for the service. None such: the deploy is named without one.
// - Several deploys match: the newest is named, and the others counted.
// ponytail: the 10 work items updated most recently are read, from a day before the window on. A deploy's work item
// last touched more than a day before it went out, or pushed out of those 10 by later edits (the panel opened much
// later), is not found; more pages of the search when a team needs them.
import api, { route } from '@forge/api';
import { LOOK_BACK_MINUTES, SLACK_SECONDS } from './deploys.js';

const CANDIDATES = 10; // work items asked about: one graph call each, at once, inside a resolver's 25 s
const DAY_MINUTES = 24 * 60;
const PAGE = 25; // the curated queries' cap
const ISSUE_ID = /^\d{1,18}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const CLOUD_ID = /^[0-9a-f-]{1,64}$/i;
const headers = { Accept: 'application/json' };

const DEPLOYMENTS = `query sherlog_linkedDeployments($id: ID!) {
  jiraWorkItemLinkedExternalDeployments(id: $id, first: ${PAGE}) {
    edges { node { __typename ... on ExternalDeployment { id displayName url state lastUpdatedAt environment { type } pipeline { displayName } } } }
  }
}`;
const PULL_REQUESTS = `query sherlog_linkedPullRequests($id: ID!) {
  jiraWorkItemLinkedExternalPullRequests(id: $id, first: ${PAGE}) {
    edges { node { __typename ... on ExternalPullRequest { id displayId title url status lastUpdatedAt author { name } } } }
  }
}`;

/** A third-party tool's words: control and format characters (bidi overrides, zero-width) out, spaces collapsed, at
    most `max` characters. */
export function cleanText(v, max = 120) {
  if (typeof v !== 'string') return '';
  const s = v.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** Only an absolute https link without credentials is kept: no javascript:, data: or relative links reach a page. */
export function safeUrl(v) {
  if (typeof v !== 'string' || v.length > 2048) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

// where a GitHub, GitLab or Bitbucket link leaves the repository's own path: /acme/payment/pull/128,
// /group/payment/-/merge_requests/3, /ws/payment/pull-requests/5, /acme/payment/actions/runs/9, /ws/payment/addon/...
const PAST_REPOSITORY = new Set(['pull', 'pulls', 'pull-requests', '-', 'merge_requests', 'actions', 'pipelines', 'deployments', 'addon', 'commit', 'commits']);

/** The repository a link points into, "acme/payment", or null when its path does not say. */
export function repoOf(url) {
  const safe = safeUrl(url);
  if (!safe) return null;
  const parts = new URL(safe).pathname.split('/').filter(Boolean);
  const end = parts.findIndex((p) => PAST_REPOSITORY.has(p));
  return end >= 2 ? cleanText(parts.slice(0, end).join('/'), 80) : null;
}

const wordsOf = (text) => String(text ?? '').toLowerCase().split(/[^a-z0-9_-]+/);
const lastOf = (repo) => repo?.split('/').at(-1);
/** Whether `service` is a whole word of any of `texts`. */
export const names = (service, ...texts) => texts.some((t) => wordsOf(t).includes(service.toLowerCase()));
const secondsOf = (iso) => (typeof iso === 'string' ? Date.parse(iso) / 1000 : NaN);

/** The work items deployed to production, updated from a day before the window on, newest first: Jira's own search,
    as the person. */
async function workItems(user, began, now) {
  const minutes = Math.max(1, Math.ceil((now / 1000 - began) / 60)) + LOOK_BACK_MINUTES + DAY_MINUTES;
  const jql = `deploymentEnvironmentType ~ "production" AND updated >= -${minutes}m ORDER BY updated DESC`;
  const res = await user.requestJira(route`/rest/api/3/search/jql?jql=${jql}&fields=summary&maxResults=${CANDIDATES}`, { headers });
  if (!res.ok) throw new Error(`Jira search answered ${res.status}`);
  return ((await res.json()).issues || []).filter((i) => ISSUE_ID.test(String(i?.id)) && ISSUE_KEY.test(i?.key));
}

/** The nodes of type `type` one curated query returns for a work item; none when it fails or answers with errors,
    which are logged. */
async function linked(user, query, field, type, id) {
  const res = await user.requestTeamworkGraph(query, { id });
  if (!res.ok) {
    console.log('sherlog teamwork graph answered', res.status, field);
    return [];
  }
  const body = await res.json();
  if (body?.errors?.length) {
    console.log('sherlog teamwork graph errors', field, body.errors.map((e) => e?.extensions?.code ?? e?.message).join('; '));
    return [];
  }
  return (body?.data?.[field]?.edges || []).map((e) => e?.node).filter((n) => n?.__typename === type && typeof n.id === 'string');
}

const deploymentOf = (n, key) => {
  const url = safeUrl(n.url);
  const pipeline = cleanText(n.pipeline?.displayName);
  return { id: n.id, key, at: secondsOf(n.lastUpdatedAt), url, repo: repoOf(url), pipeline,
    name: cleanText(n.displayName) || pipeline || 'a deploy', live: n.state === 'SUCCESSFUL' && n.environment?.type === 'PRODUCTION' };
};

const pullRequestOf = (n) => {
  const url = safeUrl(n.url);
  return { number: cleanText(n.displayId, 20).replace(/^[#!]/, ''), title: cleanText(n.title), url, repo: repoOf(url),
    author: cleanText(n.author?.name, 60), at: secondsOf(n.lastUpdatedAt), merged: n.status === 'MERGED' };
};

/** The newest merged pull request of `deploy`'s work items that it can have shipped: in its repository, or one named
    for `service`, and last updated by the time it went out. */
async function pullRequestFor(user, deploy, ids, service) {
  const all = (await Promise.all(ids.map((id) => linked(user, PULL_REQUESTS, 'jiraWorkItemLinkedExternalPullRequests', 'ExternalPullRequest', id))))
    .flat().map(pullRequestOf);
  const shipped = all.filter((pr) => pr.merged && pr.at <= deploy.at && pr.repo && (pr.repo === deploy.repo || names(service, lastOf(pr.repo))));
  return shipped.sort((a, b) => b.at - a.at)[0] ?? null;
}

/** For a finished run from the team's own monitoring with a root cause: its production deploy in the look-back before
    the outage began, as the person asking sees it in Teamwork Graph, {service, began, at, name, url, items, more, pr}
    (pr {number, title, url, repo, author} or null). Null for any other run, when nothing matches, and on any failure,
    which is logged: a site without the data, or without the scopes approved, sees what it saw before. */
export async function graphDeployOf(run, cloudId, user = api.asUser(), now = Date.now()) {
  const service = run?.verdict?.answer;
  const began = run?.began ?? run?.deploy?.began;
  // a demo's outage is simulated, a file has no time of its own, and a hand-over names no root cause
  if (run?.kind !== 'monitoring' || run.demo || typeof service !== 'string' || !Number.isFinite(began) || !CLOUD_ID.test(String(cloudId))) return null;
  try {
    const items = await workItems(user, began, now);
    const ari = (item) => `ari:cloud:jira:${cloudId}:issue/${item.id}`;
    const found = await Promise.all(items.map(async (item) => (await linked(user, DEPLOYMENTS, 'jiraWorkItemLinkedExternalDeployments', 'ExternalDeployment', ari(item)))
      .map((n) => deploymentOf(n, item.key))));
    const inWindow = (d) => d.at >= began - LOOK_BACK_MINUTES * 60 && d.at <= began + SLACK_SECONDS;
    const matching = found.flat().filter((d) => d.live && inWindow(d) && names(service, d.name, d.pipeline, lastOf(d.repo)));
    if (!matching.length) return null;
    // one deploy can ship several work items: it is linked to each, so it is counted once
    const deploys = [...new Map(matching.map((d) => [d.id, d])).values()].sort((a, b) => b.at - a.at);
    const [deploy] = deploys;
    const shipped = items.filter((item) => matching.some((d) => d.id === deploy.id && d.key === item.key));
    const pr = await pullRequestFor(user, deploy, shipped.map(ari), service);
    return { service, began, at: deploy.at, name: deploy.name, url: deploy.url, items: shipped.map((i) => i.key), more: deploys.length - 1,
      pr: pr && { number: pr.number, title: pr.title, url: pr.url, repo: pr.repo, author: pr.author } };
  } catch (err) {
    console.log('sherlog teamwork graph not read, so no deploy is named from it', err?.message ?? err);
    return null;
  }
}
