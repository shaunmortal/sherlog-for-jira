// The production deploy and pull request behind the root cause, from Teamwork Graph (src/teamwork-graph.js), with
// Forge's API replaced by a fake person whose Jira and Teamwork Graph answer as Atlassian documents them: Jira's
// search/jql as {issues: [{id, key, fields}]}; each curated query as a Relay connection, {data: {<field>: {edges:
// [{cursor, node}], pageInfo}}}, its node a union member with __typename (curated-queries page), with the fields of
// the ExternalDeployment and ExternalPullRequest object types; an error as GraphQL gives one, {data: {<field>: null},
// errors: [{message, extensions: {code}}]}; and a site without the data, or without the scopes, as an empty connection
// ("queries succeed but omit unreadable data, which can leave the results empty"). Then the words the panel and the
// rollback request show.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { route } from './forge-fakes.js';

let jira;
let graph;
const asked = []; // every request the person's Jira and Teamwork Graph were sent: [kind, path or query, variables]
const user = {
  requestJira: async (path, opts) => { asked.push(['jira', String(path)]); return jira(String(path), opts); },
  requestTeamworkGraph: async (query, variables) => { asked.push(['graph', query, variables]); return graph(query, variables); },
};
mock.module('@forge/api', { defaultExport: { asUser: () => user }, namedExports: { route } });

const { graphDeployOf, cleanText, names, repoOf, safeUrl } = await import('../src/teamwork-graph.js');
const { graphDeployParts } = await import('../src/deploys.js');
const { toRollbackAdf } = await import('../src/report.js');

const CLOUD = 'a436116f-02ce-4520-8fbb-7301462a1674';
const BEGAN = Date.UTC(2026, 11, 5, 10, 0, 0) / 1000; // when the outage began
const NOW = (BEGAN + 15 * 60) * 1000; // the panel opened a quarter of an hour later
const iso = (seconds) => new Date(seconds * 1000).toISOString();
const RUN = { kind: 'monitoring', phase: 'done', demo: false, end: BEGAN + 300, began: BEGAN, requestId: 'R',
  verdict: { answer: 'payment', causes: [{ service: 'payment', confidence: 0.9, verified: true }] } };

const ok = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
/** Jira's answer to /rest/api/3/search/jql: each work item with its id, key and the fields asked for. */
const found = (...items) => ok({ issues: items.map(([id, key]) => ({ id, key, fields: { summary: `${key} work` } })), isLast: true });
const DEPLOYMENTS = 'jiraWorkItemLinkedExternalDeployments';
const PULL_REQUESTS = 'jiraWorkItemLinkedExternalPullRequests';
/** A curated query's answer: a Relay-style connection of union nodes. */
const connection = (field, nodes) => ok({ data: { [field]: { edges: nodes.map((node, i) => ({ cursor: String(i), node })),
  pageInfo: { hasNextPage: false, endCursor: nodes.length ? String(nodes.length - 1) : null } } } });
/** An ExternalDeployment, its fields named as the object type's page names them. */
const deployment = (over = {}) => ({
  __typename: 'ExternalDeployment', id: 'ari:cloud:jira:a436116f-02ce-4520-8fbb-7301462a1674:deployment/1/9001',
  displayName: 'Deploy to production #212', url: 'https://github.com/acme/payment/actions/runs/9001', state: 'SUCCESSFUL',
  lastUpdatedAt: iso(BEGAN - 7 * 60), environment: { type: 'PRODUCTION' }, pipeline: { displayName: 'Deploy to production' }, ...over,
});
/** An ExternalPullRequest, likewise. */
const pullRequest = (over = {}) => ({
  __typename: 'ExternalPullRequest', id: 'ari:cloud:jira:a436116f-02ce-4520-8fbb-7301462a1674:pull-request/1/128', displayId: '128',
  title: 'Raise the pool size', url: 'https://github.com/acme/payment/pull/128', status: 'MERGED', lastUpdatedAt: iso(BEGAN - 20 * 60),
  author: { name: 'Ana Lee' }, ...over,
});
const ari = (id) => `ari:cloud:jira:${CLOUD}:issue/${id}`;
/** The graph answering per work item: `deploys` and `prs` map an issue id to its nodes. */
const answering = ({ deploys = {}, prs = {} }) => async (query, { id }) => {
  const issue = id.split('/').at(-1);
  if (query.includes(DEPLOYMENTS)) return connection(DEPLOYMENTS, deploys[issue] ?? []);
  return connection(PULL_REQUESTS, prs[issue] ?? []);
};
const lookup = (run = RUN) => graphDeployOf(run, CLOUD, user, NOW);
const words = (g) => graphDeployParts(g).map((p) => p.text).join('');

beforeEach(() => {
  asked.length = 0;
  jira = async () => found(['10041', 'DEV-41']);
  graph = answering({ deploys: { 10041: [deployment()] }, prs: { 10041: [pullRequest()] } });
});

test('the production deploy of the root cause, and its pull request, from the work items Jira finds deployed to production, as the person', async () => {
  const g = await lookup();
  assert.deepEqual(g, { service: 'payment', began: BEGAN, at: BEGAN - 7 * 60, name: 'Deploy to production #212',
    url: 'https://github.com/acme/payment/actions/runs/9001', items: ['DEV-41'], more: 0,
    pr: { number: '128', title: 'Raise the pool size', url: 'https://github.com/acme/payment/pull/128', repo: 'acme/payment', author: 'Ana Lee' } });
  // Jira's search first: the work items deployed to production, from a day before the 30 minutes on, newest first
  const minutes = 15 + 30 + 24 * 60;
  assert.deepEqual(asked[0], ['jira', `/rest/api/3/search/jql?jql=${encodeURIComponent(`deploymentEnvironmentType ~ "production" AND updated >= -${minutes}m ORDER BY updated DESC`)}&fields=summary&maxResults=10`]);
  // then each one's deployments and, for the one that matched, its pull requests, by the work item's ARI
  const queries = asked.filter(([kind]) => kind === 'graph');
  assert.deepEqual(queries.map(([, q, v]) => [q.match(/jiraWorkItemLinked\w+/)[0], v]),
    [[DEPLOYMENTS, { id: ari('10041') }], [PULL_REQUESTS, { id: ari('10041') }]]);
  assert.match(queries[0][1], /\.\.\. on ExternalDeployment \{ id displayName url state lastUpdatedAt environment \{ type \} pipeline \{ displayName \} \}/);
  assert.match(queries[1][1], /\.\.\. on ExternalPullRequest \{ id displayId title url status lastUpdatedAt author \{ name \} \}/);
  assert.match(queries[0][1], /first: 25\)/); // the curated queries' cap
  assert.equal(words(g), 'Deployed with PR #128 "Raise the pool size" (acme/payment, Ana Lee, deployed 7 minutes before the outage began), '
    + 'in Deploy to production #212 for DEV-41.');
  assert.deepEqual(graphDeployParts(g).filter((p) => p.href).map((p) => [p.text, p.href]),
    [['PR #128', 'https://github.com/acme/payment/pull/128'], ['Deploy to production #212', 'https://github.com/acme/payment/actions/runs/9001']]);
});

test('a site without deployments sent to Jira, or without the scopes approved, gets nothing: no work item found, or empty answers', async () => {
  jira = async () => found();
  assert.equal(await lookup(), null);
  assert.deepEqual(asked.map(([kind]) => kind), ['jira']); // and the graph is not asked
  // a missing or disabled scope: "queries succeed but omit unreadable data, which can leave the results empty"
  jira = async () => found(['10041', 'DEV-41'], ['10042', 'DEV-42']);
  graph = async (query) => connection(query.includes(DEPLOYMENTS) ? DEPLOYMENTS : PULL_REQUESTS, []);
  assert.equal(await lookup(), null);
  // an answer with no data at all
  graph = async () => ok({ data: { [DEPLOYMENTS]: null } });
  assert.equal(await lookup(), null);
});

test('any error shows nothing and is logged: Jira refusing the search, the graph answering an error, a failed request, a network failure', async (t) => {
  const logged = t.mock.method(console, 'log', () => {});
  jira = async () => ok({ errorMessages: ["Field 'deploymentEnvironmentType' does not exist"] }, 400);
  assert.equal(await lookup(), null);
  assert.match(logged.mock.calls.at(-1).arguments.join(' '), /teamwork graph not read.*Jira search answered 400/);
  jira = async () => found(['10041', 'DEV-41']);
  graph = async () => ok({ data: { [DEPLOYMENTS]: null }, errors: [{ message: 'Installation not found', extensions: { code: 'INSTALLATION_NOT_FOUND' } }] });
  assert.equal(await lookup(), null);
  assert.deepEqual(logged.mock.calls.at(-1).arguments, ['sherlog teamwork graph errors', DEPLOYMENTS, 'INSTALLATION_NOT_FOUND']);
  // errors beside data: the data is not trusted either
  graph = async () => ok({ data: { [DEPLOYMENTS]: { edges: [{ cursor: '0', node: deployment() }] } }, errors: [{ message: 'partial' }] });
  assert.equal(await lookup(), null);
  assert.deepEqual(logged.mock.calls.at(-1).arguments, ['sherlog teamwork graph errors', DEPLOYMENTS, 'partial']);
  graph = async () => ok({ errors: [{ message: 'Unauthorized' }] }, 401);
  assert.equal(await lookup(), null);
  assert.deepEqual(logged.mock.calls.at(-1).arguments, ['sherlog teamwork graph answered', 401, DEPLOYMENTS]);
  graph = async () => { throw new Error('socket hang up'); };
  assert.equal(await lookup(), null);
  assert.match(logged.mock.calls.at(-1).arguments.join(' '), /socket hang up/);
});

test('only a successful deploy to production counts, from 30 minutes before the outage began to 60 s after', async () => {
  const at = (seconds) => deployment({ lastUpdatedAt: iso(seconds) });
  const only = async (node) => {
    graph = answering({ deploys: { 10041: [node] } });
    return (await lookup())?.at ?? null;
  };
  assert.equal(await only(at(BEGAN - 30 * 60)), BEGAN - 30 * 60);
  assert.equal(await only(at(BEGAN + 60)), BEGAN + 60);
  assert.equal(await only(at(BEGAN - 30 * 60 - 1)), null);
  assert.equal(await only(at(BEGAN + 61)), null);
  assert.equal(await only(deployment({ environment: { type: 'STAGING' } })), null);
  assert.equal(await only(deployment({ environment: null })), null);
  for (const state of ['FAILED', 'IN_PROGRESS', 'ROLLED_BACK', 'CANCELLED', 'PENDING', 'UNKNOWN']) {
    assert.equal(await only(deployment({ state })), null, state);
  }
  assert.equal(await only(deployment({ lastUpdatedAt: null })), null); // no time, no claim
  assert.equal(await only({ ...deployment(), __typename: 'ExternalBuild' }), null);
});

test("the service matches as a whole word of the deployment's name, its pipeline's, or its repository's; nothing else", async () => {
  assert.ok(names('payment', 'Deploy payment to prod'));
  assert.ok(names('payment', 'PAYMENT'));
  assert.ok(names('payment', null, 'payment.prod'));
  assert.ok(names('orders-api', 'orders-api deploy'));
  for (const other of ['payment-api', 'deploy-payment', 'payments', 'payment_v2', 'prepayment', 'Deploy to production', '', null]) {
    assert.ok(!names('payment', other), other);
  }
  const only = async (node) => {
    graph = answering({ deploys: { 10041: [node] } });
    return (await lookup())?.name ?? null;
  };
  const elsewhere = { url: 'https://github.com/acme/payments/actions/runs/1' };
  assert.equal(await only(deployment(elsewhere)), null); // another repository, unnamed: nothing
  assert.equal(await only(deployment({ ...elsewhere, displayName: 'payment #12' })), 'payment #12');
  assert.equal(await only(deployment({ ...elsewhere, pipeline: { displayName: 'deploy payment' } })), 'Deploy to production #212');
  // no name of its own: its pipeline's names it
  assert.equal(await only(deployment({ displayName: '  ', pipeline: { displayName: 'payment' } })), 'payment');
  // the work item's own pull request in the service's repository does not make another repository's deploy its own
  graph = answering({ deploys: { 10041: [deployment(elsewhere)] }, prs: { 10041: [pullRequest()] } });
  assert.equal(await lookup(), null);
});

test("its pull request: merged by the time the deploy went out, in the deploy's repository or one named for the service; none, the deploy alone", async () => {
  const withPr = async (pr, deploy = deployment()) => {
    graph = answering({ deploys: { 10041: [deploy] }, prs: { 10041: [pr] } });
    return lookup();
  };
  for (const status of ['OPEN', 'DRAFT', 'DECLINED', 'UNKNOWN']) assert.equal((await withPr(pullRequest({ status }))).pr, null, status);
  assert.equal((await withPr(pullRequest({ lastUpdatedAt: iso(BEGAN - 6 * 60) }))).pr, null); // merged after the deploy went out
  assert.equal((await withPr(pullRequest({ url: 'https://github.com/acme/shared-lib/pull/7' }))).pr, null); // another repository
  assert.equal((await withPr(pullRequest({ url: 'javascript:alert(1)' }))).pr, null); // a link that is not https: no repository
  const alone = await withPr(pullRequest({ status: 'OPEN' }));
  assert.equal(words(alone), 'payment was deployed to production 7 minutes before the outage began, in Deploy to production #212 for DEV-41.');
  // a monorepo: the deploy matched by its pipeline, its pull request in the same repository
  const mono = await withPr(pullRequest({ url: 'https://github.com/acme/shop/pull/90', displayId: '#90' }),
    deployment({ url: 'https://github.com/acme/shop/actions/runs/5', pipeline: { displayName: 'Deploy payment' } }));
  assert.deepEqual(mono.pr, { number: '90', title: 'Raise the pool size', url: 'https://github.com/acme/shop/pull/90', repo: 'acme/shop', author: 'Ana Lee' });
  // GitLab and Bitbucket links name their repositories too; with no author or title, those are left out
  const gitlab = await withPr(pullRequest({ url: 'https://gitlab.com/acme/pay/payment/-/merge_requests/3', displayId: '!3', title: null, author: null }));
  assert.equal(words(gitlab), 'Deployed with PR #3 (acme/pay/payment, deployed 7 minutes before the outage began), in Deploy to production #212 for DEV-41.');
  const newest = await withPr(pullRequest({ displayId: null }));
  assert.equal(graphDeployParts(newest)[1].text, 'a pull request');
});

test('several matching deploys: the newest is named and the others counted; one deploy shipping two work items is counted once', async () => {
  jira = async () => found(['10041', 'DEV-41'], ['10042', 'DEV-42'], ['10043', 'DEV-43']);
  const second = deployment({ id: 'ari:cloud:jira:x:deployment/1/9002', displayName: 'Deploy to production #213', lastUpdatedAt: iso(BEGAN - 2 * 60) });
  graph = answering({ deploys: { 10041: [deployment()], 10042: [second], 10043: [second] },
    prs: { 10042: [pullRequest({ displayId: '131', lastUpdatedAt: iso(BEGAN - 10 * 60) })], 10043: [pullRequest({ displayId: '130', lastUpdatedAt: iso(BEGAN - 15 * 60) })] } });
  const g = await lookup();
  assert.equal(g.name, 'Deploy to production #213');
  assert.deepEqual(g.items, ['DEV-42', 'DEV-43']);
  assert.equal(g.more, 1);
  assert.equal(g.pr.number, '131'); // the newest of the work items' pull requests
  // the pull requests of the named deploy's work items only
  assert.deepEqual(asked.filter(([, q]) => String(q).includes(PULL_REQUESTS)).map(([, , v]) => v.id), [ari('10042'), ari('10043')]);
  assert.equal(words(g), 'Deployed with PR #131 "Raise the pool size" (acme/payment, Ana Lee, deployed 2 minutes before the outage began), '
    + 'in Deploy to production #213 for DEV-42, DEV-43. 1 more deploy of payment went to production in those 30 minutes.');
  assert.match(words({ ...g, more: 2, at: BEGAN }), /deployed as the outage began\), .* 2 more deploys of payment went/);
});

test("asked only for a root cause from the team's own monitoring with a known start: never a demo, a file, a hand-over", async () => {
  const none = [
    { ...RUN, demo: true }, { ...RUN, kind: 'upload' }, { ...RUN, kind: 'sample' }, { ...RUN, kind: 'drill' },
    { ...RUN, verdict: { answer: null, causes: [{ service: 'payment' }] } }, { ...RUN, began: undefined }, null,
  ];
  for (const run of none) assert.equal(await lookup(run), null, JSON.stringify(run));
  assert.equal(await graphDeployOf(RUN, 'not a site/../x', user, NOW), null);
  assert.deepEqual(asked, []);
  // a run kept before the start was kept on it: the start kube-state-metrics was asked about
  const { began, ...older } = RUN;
  assert.equal((await lookup({ ...older, deploy: { service: 'payment', began, at: null } })).at, BEGAN - 7 * 60);
  // and the person's own Forge API by default
  assert.equal((await graphDeployOf(RUN, CLOUD, undefined, NOW)).name, 'Deploy to production #212');
});

test("a third-party tool's words and links are cleaned before a page or Jira shows them", () => {
  assert.equal(cleanText('Fix‮gnp.exe\u0000 the   pool\n\tsize​'), 'Fix gnp.exe the pool size');
  assert.equal(cleanText('x'.repeat(200)), `${'x'.repeat(119)}…`);
  assert.equal(cleanText(42), '');
  assert.equal(safeUrl('https://github.com/acme/payment/pull/128'), 'https://github.com/acme/payment/pull/128');
  for (const bad of ['http://github.com/a/b', 'javascript:alert(1)', 'data:text/html,x', '/browse/DEV-1', 'https://u:p@github.com/a',
    `https://x.io/${'a'.repeat(2048)}`, 'not a url', null]) {
    assert.equal(safeUrl(bad), null, bad);
  }
  assert.equal(repoOf('https://bitbucket.org/ws/payment/pull-requests/5'), 'ws/payment');
  assert.equal(repoOf('https://bitbucket.org/ws/payment/addon/pipelines/home#!/results/12'), 'ws/payment');
  assert.equal(repoOf('https://github.com/acme/payment'), null); // no marker: the path does not say where the repository ends
  assert.equal(repoOf('https://ci.acme.io/job/payment/12/'), null);
  assert.equal(repoOf('https://github.com/pull/1'), null);
});

test("the rollback request names the deploy Teamwork Graph showed, linked, above kube-state-metrics' line; without it, as before", async () => {
  const g = await lookup();
  const issue = { key: 'INC-4', summary: 'Orders failing' };
  const ksm = { ...RUN, deploy: { service: 'payment', began: BEGAN, at: BEGAN - 360, replicaset: 'payment-7c9d8f6b5d', namespace: 'shop' } };
  const doc = toRollbackAdf(ksm, issue, g);
  const paragraphs = doc.content.filter((n) => n.type === 'paragraph');
  const deployed = paragraphs.findIndex((p) => p.content[0].text === 'Deployed: ');
  assert.equal(paragraphs[deployed + 1].content[0].text, 'Which deploy: ');
  assert.equal(paragraphs[deployed].content.slice(1).map((n) => n.text).join(''), words(g));
  assert.deepEqual(paragraphs[deployed].content.filter((n) => n.marks?.[0]?.type === 'link').map((n) => [n.text, n.marks[0].attrs.href]),
    [['PR #128', 'https://github.com/acme/payment/pull/128'], ['Deploy to production #212', 'https://github.com/acme/payment/actions/runs/9001']]);
  assert.deepEqual(toRollbackAdf(ksm, issue, null), toRollbackAdf(ksm, issue));
  assert.ok(!JSON.stringify(toRollbackAdf(ksm, issue)).includes('Deployed: '));
});
