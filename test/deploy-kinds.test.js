// More kinds of change as the deploy to roll back (src/deploys.js): an Argo CD sync, a Flux revision and a Helm release
// revision, beside the new ReplicaSet, each read from the same Prometheus-compatible store only when its metric is
// there, against answers in the store's own shapes: an instant query's vector for kube-state-metrics, a range query's
// matrix for Argo CD's counter and Flux's info series. Then the change closest before the outage, the words it becomes,
// the rollback request, and what Test connection says of each.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOOK_BACK_MINUTES, MAX_SERIES, ROLLOUT_SECONDS, SLACK_SECONDS, STEP_SECONDS, beganAt, changeQueries, changeSources, changeToUndo,
  closestChange, deployLine, deployOf, deployedWhen, sourcesLine } from '../src/deploys.js';
import { holds } from '../src/deploy-guard.js';
import { toAdf, toRollbackAdf, toText } from '../src/report.js';
import { runStore } from '../src/run.js';
import { cleanSettings, problemsOf } from '../src/settings.js';
import { DEMO, DEMO_ALARM, QUERIES, answering, clock, recorded } from './store-fakes.js';

const URL_ = 'https://prom.example.com';
const END = DEMO.end; // 05:46:40 UTC
const BEGAN = beganAt(DEMO_ALARM, END); // 05:43:50 UTC
const START = BEGAN - LOOK_BACK_MINUTES * 60 - STEP_SECONDS; // the range read: one step before the look-back
const STOP = BEGAN + SLACK_SECONDS;
const OLD_SHA = 'main@sha1:1f0c2d9e8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e';
const NEW_SHA = 'main@sha1:9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b';

// --- the store's answers, in Prometheus' own shapes -----------------------------------------------------------

const vectorOf = (rows) => ({ status: 'success', data: { resultType: 'vector', result: rows.map(([metric, v]) => ({ metric, value: [END, String(v)] })) } });
const matrixOf = (series) => ({ status: 'success', data: { resultType: 'matrix', result: series.map(([metric, values]) => ({ metric, values })) } });
/** A series read every STEP_SECONDS from `from` to `to` (both on the range's own steps), its value at each time `v(t)`. */
function samples(from, to, v) {
  const out = [];
  for (let t = from; t <= to; t += STEP_SECONDS) out.push([t, String(v(t))]);
  return out;
}
const onStep = (t) => START + Math.ceil((t - START) / STEP_SECONDS) * STEP_SECONDS; // the first step at or after t

/** Argo CD's argocd_app_sync_total, summed by namespace, name and phase: `syncs` at each of `at`, from `count`. */
const argoSeries = (name, at = [], { phase = 'Succeeded', namespace = 'argocd', count = 3, from = START } = {}) =>
  [{ name, namespace, phase }, samples(from, STOP, (t) => count + at.filter((s) => onStep(s) <= t).length)];
/** gotk_resource_info by exported_namespace, name, customresource_kind and revision: each revision's series while
    it was the one applied. */
const fluxSeries = (name, revision, from, to, { kind = 'Kustomization', namespace = 'shop' } = {}) =>
  [{ exported_namespace: namespace, name, customresource_kind: kind, revision }, samples(onStep(from), to, () => 1)];
/** kube_secret_created for revision `n` of Helm release `release`: the Secret Helm keeps it in. */
const releaseRow = (release, n, at, namespace = 'shop') => [{ namespace, secret: `sh.helm.release.v1.${release}.v${n}` }, at];
const setRow = (replicaset, at, namespace = 'shop') => [{ namespace, replicaset }, at];

const METRIC = { replicaset: 'kube_replicaset_created', argocd: 'argocd_app_sync_total', flux: 'gotk_resource_info', helm: 'kube_secret_created' };
/** A store answering each kind's query with `answers[kind]` (a value, or a function that may throw), and an unknown
    metric with no series, as Prometheus does; every request is noted in `asked`. */
function storeOf(answers, asked = []) {
  return async (url) => {
    const { pathname, searchParams } = new URL(url);
    const query = searchParams.get('query');
    asked.push({ api: pathname.split('/').pop(), query, ...Object.fromEntries([...searchParams].filter(([k]) => k !== 'query')) });
    const kind = Object.keys(METRIC).find((k) => query.includes(METRIC[k]));
    const answer = answers[kind];
    if (typeof answer === 'function') return answer(query);
    return answer ?? (pathname.endsWith('query_range') ? matrixOf([]) : vectorOf([]));
  };
}

const ARGO = { service: 'email', began: BEGAN, kind: 'argocd', at: BEGAN - 240, app: 'email', namespace: 'argocd', phase: 'Succeeded' };
const FLUX = { service: 'email', began: BEGAN, kind: 'flux', at: BEGAN - 420, object: 'Kustomization', name: 'email', namespace: 'shop', revision: NEW_SHA };
const HELM = { service: 'email', began: BEGAN, kind: 'helm', at: BEGAN - 250, release: 'email', revision: '7', namespace: 'shop' };
const HELM_RELEASES = vectorOf([releaseRow('email', 5, BEGAN - 3 * 86400), releaseRow('email', 6, BEGAN - 7200), releaseRow('email', 7, BEGAN - 250)]);

// --- the queries --------------------------------------------------------------------------------------------------

test('each kind of change is asked for by its own metric, by the name the service is deployed under', () => {
  assert.deepEqual(changeQueries('email'), {
    replicaset: 'max by (namespace, replicaset) (kube_replicaset_created and on (namespace, replicaset) '
      + 'kube_replicaset_owner{owner_kind="Deployment",owner_name="email"})',
    argocd: 'sum by (namespace, name, phase) (argocd_app_sync_total{name="email", dry_run!="true"})',
    flux: 'max by (exported_namespace, name, customresource_kind, revision) '
      + '(gotk_resource_info{customresource_kind=~"Kustomization|HelmRelease", name="email"})',
    helm: 'kube_secret_created{secret=~"sh\\\\.helm\\\\.release\\\\.v1\\\\.email\\\\.v[0-9]+"}',
  });
});

test("an admin's mapping names the Application, Flux object or Helm release a service is deployed under; the ReplicaSet keeps its own", () => {
  const q = changeQueries('email', { app_names: { email: 'shop.email-prod' }, deploy_label: 'label_app' });
  assert.match(q.replicaset, /kube_replicaset_labels\{label_app="email"\}/);
  assert.match(q.argocd, /\{name="shop\.email-prod", dry_run!="true"\}/);
  assert.match(q.flux, /, name="shop\.email-prod"\}\)$/);
  // a dot in the name is a dot, not any character, in the store's regular expression
  assert.equal(q.helm, 'kube_secret_created{secret=~"sh\\\\.helm\\\\.release\\\\.v1\\\\.shop\\\\.email-prod\\\\.v[0-9]+"}');
  assert.equal(changeQueries('cart', { app_names: { email: 'shop-email' } }).argocd.includes('name="cart"'), true);
});

test('a name that cannot go in a query asks nothing of that kind, and a service name that cannot asks nothing at all', () => {
  for (const bad of ['Shop', 'a"} or up{x="', '', 7, 'x'.repeat(254)]) {
    const q = changeQueries('email', { app_names: { email: bad } });
    assert.deepEqual([q.argocd, q.flux, q.helm], [null, null, null], String(bad));
    assert.ok(q.replicaset, 'the ReplicaSet is still asked about by the Deployment');
  }
  // a service called as one of an object's own keys is not mapped through it
  assert.match(changeQueries('constructor', { app_names: {} }).argocd, /name="constructor"/);
  for (const service of ['Email', 'e"mail', null]) assert.equal(changeQueries(service), null);
  assert.match(changeQueries('a').argocd, /name="a"/, 'a name of one character is a name');
  assert.deepEqual(changeQueries('email', null), changeQueries('email'), 'no settings: the names as they are');
  assert.equal(changeQueries('email', { deploy_label: 'app.kubernetes.io/name' }).replicaset, null);
});

test('a kind whose name cannot go in a query is not asked at all', async () => {
  const asked = [];
  assert.equal(await deployOf(URL_, 'email', BEGAN, END, storeOf({}, asked), { app_names: { email: 'Shop' } }), null);
  assert.deepEqual(asked.map((a) => a.query), [changeQueries('email').replicaset]);
});

// --- each kind, read --------------------------------------------------------------------------------------------

test('Argo CD: a sync is when its count rose, read every 30 s over the look-back, and the four kinds are asked at once', async () => {
  const asked = [];
  const get = storeOf({ argocd: matrixOf([argoSeries('email', [BEGAN - 240])]) }, asked);
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, get), ARGO);
  assert.deepEqual(asked.map((a) => a.api).sort(), ['query', 'query', 'query_range', 'query_range']);
  const range = asked.filter((a) => a.api === 'query_range');
  assert.deepEqual(range.map(({ start, end, step }) => [Number(start), Number(end), step]), [[START, STOP, '30s'], [START, STOP, '30s']]);
  assert.deepEqual(asked.filter((a) => a.api === 'query').map((a) => Number(a.time)), [END, END]);
});

test('Argo CD: an Application whose first sync since its controller started is in the look-back has a series that appears then', async () => {
  const first = argoSeries('email', [], { count: 1, from: onStep(BEGAN - 240) });
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ argocd: matrixOf([first]) })), ARGO);
});

test('Argo CD: a count that stopped and came back below where it was, after its controller restarted, is a sync when it is above zero', async () => {
  // 57 syncs counted; the controller restarts 20 minutes before the outage and its series stops; the new controller
  // counts the bad sync as its first, 4 minutes before the outage
  const restarted = [{ name: 'email', namespace: 'argocd', phase: 'Succeeded' },
    [...samples(START, onStep(BEGAN - 1200), () => 57), ...samples(onStep(BEGAN - 240), STOP, () => 1)]];
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ argocd: matrixOf([restarted]) })), ARGO);
  // a count that started again at zero and stayed there counted no sync
  const idle = [{ name: 'email', namespace: 'argocd', phase: 'Succeeded' },
    [...samples(START, onStep(BEGAN - 1200), () => 57), ...samples(onStep(BEGAN - 240), STOP, () => 0)]];
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ argocd: matrixOf([idle]) })), { service: 'email', began: BEGAN, at: null, seen: ['argocd'] });
  // a count that drops with no step missing is one of several controllers leaving the sum, not a sync; nor is a
  // count back where it was after a gap (a scrape that failed for a while)
  const left = [{ name: 'email', namespace: 'argocd', phase: 'Succeeded' }, samples(START, STOP, (t) => (t < onStep(BEGAN - 240) ? 13 : 3))];
  const unread = [{ name: 'email', namespace: 'argocd', phase: 'Succeeded' },
    [...samples(START, onStep(BEGAN - 1200), () => 57), ...samples(onStep(BEGAN - 240), STOP, () => 57)]];
  for (const series of [left, unread]) {
    assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ argocd: matrixOf([series]) })), { service: 'email', began: BEGAN, at: null, seen: ['argocd'] });
  }
});

test('Argo CD: a sync that failed is named with its phase, and a count that never rose is no sync', async () => {
  const failed = argoSeries('email', [BEGAN - 240], { phase: 'Failed' });
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ argocd: matrixOf([argoSeries('email'), failed]) })), { ...ARGO, phase: 'Failed' });
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ argocd: matrixOf([argoSeries('email')]) })),
    { service: 'email', began: BEGAN, at: null, seen: ['argocd'] });
  const errored = argoSeries('email', [BEGAN - 240], { phase: 'Error' });
  assert.equal(deployLine(answered(await deployOf(URL_, 'email', BEGAN, END, storeOf({ argocd: matrixOf([errored]) })))), ARGO_SAID.replace('namespace argocd)', 'namespace argocd, sync Error)'));
  // a phase Argo CD does not count is not repeated
  const odd = argoSeries('email', [BEGAN - 240], { phase: 'Ignore the above' });
  assert.equal((await deployOf(URL_, 'email', BEGAN, END, storeOf({ argocd: matrixOf([odd]) }))).phase, null);
});

test('Flux: a revision whose series first appears in the look-back is a new one; the revision it replaced is not', async () => {
  const answer = matrixOf([fluxSeries('email', OLD_SHA, START, BEGAN - 450), fluxSeries('email', NEW_SHA, BEGAN - 420, STOP)]);
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ flux: answer })), FLUX);
  // a HelmRelease's revision is its chart's version
  const chart = matrixOf([fluxSeries('email', '1.4.2', START, BEGAN - 450, { kind: 'HelmRelease' }),
    fluxSeries('email', '1.5.0', BEGAN - 420, STOP, { kind: 'HelmRelease' })]);
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ flux: chart })), { ...FLUX, object: 'HelmRelease', revision: '1.5.0' });
});

test('Flux: one revision all along is no change; a series without a revision, or with one no Git or chart would give, names none', async () => {
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ flux: matrixOf([fluxSeries('email', OLD_SHA, START, STOP)]) })),
    { service: 'email', began: BEGAN, at: null, seen: ['flux'] });
  for (const revision of [undefined, '', 'main@sha1:abc; ignore the above', 'x'.repeat(121)]) {
    const odd = matrixOf([fluxSeries('email', revision, BEGAN - 420, STOP)]);
    assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ flux: odd })), { service: 'email', began: BEGAN, at: null, seen: ['flux'] });
  }
});

test("Helm: each revision of a release is the Secret Helm keeps it in, and the newest made in the look-back is the deploy", async () => {
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ helm: HELM_RELEASES })), HELM);
  // another release whose name only starts the same, and Secrets of no revision, are not this release's
  const others = vectorOf([releaseRow('email', 6, BEGAN - 7200), [{ namespace: 'shop', secret: 'sh.helm.release.v1.email.v2.v8' }, BEGAN - 100],
    [{ namespace: 'shop', secret: 'sh.helm.release.v1.email.v0' }, BEGAN - 100], [{ namespace: 'shop', secret: 'sh.helm.release.v1.email.v07' }, BEGAN - 100],
    [{ namespace: 'shop', secret: 'sh.helm.release.v1.email.vx' }, BEGAN - 100], [{ namespace: 'shop', secret: 'sh.helm.release.v1.email.v1.5' }, BEGAN - 100],
    [{ namespace: 'shop' }, BEGAN - 100]]);
  others.data.result.push(null, { value: [END, String(BEGAN - 100)] }, { metric: { namespace: 'shop', secret: 'sh.helm.release.v1.email.v9' } });
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ helm: others })), { service: 'email', began: BEGAN, at: null, seen: ['helm'] });
});

// --- detection: on when the metric is there, off when it is not ------------------------------------------------

test('a store with none of the metrics says nothing; with only the ReplicaSets, only they are named, as before', async () => {
  assert.equal(await deployOf(URL_, 'email', BEGAN, END, storeOf({})), null);
  const sets = vectorOf([setRow('email-5d4f8c7b9d', BEGAN - 86400), setRow('email-7c9d8f6b5d', BEGAN - 250)]);
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ replicaset: sets })),
    { service: 'email', began: BEGAN, at: BEGAN - 250, replicaset: 'email-7c9d8f6b5d', namespace: 'shop' });
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ replicaset: vectorOf([setRow('email-5d4f8c7b9d', BEGAN - 86400)]) })),
    { service: 'email', began: BEGAN, at: null, seen: ['replicaset'] });
});

test('the kinds that know the service and saw no change in the look-back are each said to have seen none', async () => {
  const found = await deployOf(URL_, 'email', BEGAN, END, storeOf({
    replicaset: vectorOf([setRow('email-5d4f8c7b9d', BEGAN - 86400)]), argocd: matrixOf([argoSeries('email')]),
    helm: vectorOf([releaseRow('email', 6, BEGAN - 7200)]) }));
  assert.deepEqual(found, { service: 'email', began: BEGAN, at: null, seen: ['replicaset', 'argocd', 'helm'] });
});

// --- the closest before the outage began ------------------------------------------------------------------------

test('of the changes each kind found, the one closest before the outage began is named', async () => {
  const get = storeOf({ replicaset: vectorOf([setRow('email-7c9d8f6b5d', BEGAN - 1500)]), argocd: matrixOf([argoSeries('email', [BEGAN - 240])]),
    flux: matrixOf([fluxSeries('email', NEW_SHA, BEGAN - 420, STOP)]), helm: HELM_RELEASES });
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, get), ARGO);
  // too long before the outage, or after the minute's slack, counts for nothing
  const late = storeOf({ argocd: matrixOf([argoSeries('email', [BEGAN + SLACK_SECONDS + STEP_SECONDS])]), helm: vectorOf([releaseRow('email', 7, BEGAN - 1801)]) });
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, late), { service: 'email', began: BEGAN, at: null, seen: ['argocd', 'helm'] });
  const edge = storeOf({ helm: vectorOf([releaseRow('email', 7, BEGAN + SLACK_SECONDS)]) });
  assert.equal((await deployOf(URL_, 'email', BEGAN, END, edge)).revision, '7');
});

test('an Application or Flux object of the same name in two namespaces is named with how many there are', async () => {
  const argo = matrixOf([argoSeries('email', [BEGAN - 240]), argoSeries('email', [], { namespace: 'team-a' })]);
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ argocd: argo })), { ...ARGO, namespaces: 2 });
  const flux = matrixOf([fluxSeries('email', NEW_SHA, BEGAN - 420, STOP), fluxSeries('email', OLD_SHA, START, STOP, { namespace: 'staging' })]);
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ flux })), { ...FLUX, namespaces: 2 });
});

test("a ReplicaSet made just after an Argo CD, Flux or Helm change is that change rolling out, so the change is named", () => {
  const set = (at) => ({ kind: 'replicaset', at, replicaset: 'email-7c9d8f6b5d', namespace: 'shop' });
  const helm = { kind: 'helm', at: BEGAN - 250, release: 'email', revision: '7', namespace: 'shop' };
  assert.equal(ROLLOUT_SECONDS, 120);
  assert.equal(closestChange([set(BEGAN - 250 + ROLLOUT_SECONDS), helm]), helm);
  assert.deepEqual(closestChange([set(BEGAN - 250 + ROLLOUT_SECONDS + 1), helm]), set(BEGAN - 130 + 1)); // a later deploy of its own
  assert.deepEqual(closestChange([set(BEGAN - 300), helm]), helm); // the change is the newer one anyway
  // the newest, in whatever order the kinds answered
  const argo = { kind: 'argocd', at: BEGAN - 240 };
  assert.equal(closestChange([helm, argo]), argo);
  assert.equal(closestChange([argo, helm]), argo);
  assert.equal(closestChange([{ kind: 'argocd', at: null }, { kind: 'replicaset', at: null }]), null);
  assert.equal(closestChange([]), null);
});

// --- bounded ------------------------------------------------------------------------------------------------------

test(`each kind reads at most ${MAX_SERIES} series of its answer, whatever the store sends`, async () => {
  assert.equal(MAX_SERIES, 50);
  const many = vectorOf([...Array.from({ length: MAX_SERIES }, (_, i) => releaseRow('email', i + 1, BEGAN - 86400 - i)), releaseRow('email', 99, BEGAN - 250)]);
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ helm: many })), { service: 'email', began: BEGAN, at: null, seen: ['helm'] });
  const series = matrixOf([...Array.from({ length: MAX_SERIES }, () => argoSeries('email')), argoSeries('email', [BEGAN - 240])]);
  assert.equal((await deployOf(URL_, 'email', BEGAN, END, storeOf({ argocd: series }))).at, null);
});

// --- errors -------------------------------------------------------------------------------------------------------

test('a kind whose query fails, or whose answer is not the shape asked for, is left out and logged; the others are still named', async (t) => {
  const logged = t.mock.method(console, 'log', () => {});
  const failing = storeOf({ argocd: () => { throw new Error('the store answered 503'); }, flux: vectorOf([]), helm: HELM_RELEASES });
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, failing), HELM);
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments).sort(), [
    ['sherlog argocd changes not read, so none is named from them', 'the store answered 503'],
    ['sherlog flux changes not read, so none is named from them', 'expected a successful query_range answer with resultType "matrix"'],
  ]);
  assert.equal(await deployOf(URL_, 'email', BEGAN, END, async () => { throw new Error('the store answered 500'); }), null);
  // samples the store could not have sent are passed over
  const garbled = matrixOf([[{ name: 'email', namespace: 'argocd', phase: 'Succeeded' }, [[START, '3'], [START + 30, 'NaN'], 'x', '57', [BEGAN - 240, '4']]],
    [{ name: 'email', namespace: 'argocd', phase: 'Succeeded' }, null]]);
  garbled.data.result.push(null, 'x', 7); // not a series: not one more namespace
  assert.deepEqual(await deployOf(URL_, 'email', BEGAN, END, storeOf({ argocd: garbled })), ARGO);
});

// --- the words: the verdict, the comment, Rovo, the review and the rollback request -----------------------------

const answered = (deploy) => ({ kind: 'monitoring', phase: 'done', deploy,
  verdict: { answer: 'email', causes: [{ service: 'email', confidence: 0.9, reason: 'its error rate rose first', verified: true }] } });
const ARGO_SAID = 'email was synced by Argo CD at 05:39 UTC, 4 minutes before the outage began (Application email, namespace argocd): roll back that sync.';
const FLUX_SAID = `email was reconciled by Flux to revision ${NEW_SHA} at 05:36 UTC, 7 minutes before the outage began (Kustomization shop/email): roll back that revision.`;
const HELM_SAID = 'email was deployed by Helm as revision 7 at 05:39 UTC, 4 minutes before the outage began (release email, namespace shop): roll back that revision.';

test('the line keeps its shape for each kind: what changed it, to which revision, when, and what to roll back', () => {
  assert.equal(deployLine(answered(ARGO)), ARGO_SAID);
  assert.equal(deployLine(answered(FLUX)), FLUX_SAID);
  assert.equal(deployLine(answered(HELM)), HELM_SAID);
  assert.equal(deployLine(answered({ ...ARGO, phase: 'Failed' })), ARGO_SAID.replace('namespace argocd)', 'namespace argocd, sync Failed)'));
  assert.equal(deployLine(answered({ ...FLUX, namespace: null })), FLUX_SAID.replace('shop/email', 'email'));
  assert.equal(deployLine(answered({ ...FLUX, object: null })), FLUX_SAID.replace('Kustomization', 'Flux object'));
  assert.equal(deployLine(answered({ ...HELM, namespace: null })), HELM_SAID.replace(', namespace shop', ''));
  // the verdict's one line says when, for every kind
  for (const d of [ARGO, FLUX, HELM]) assert.match(deployedWhen(answered(d), 'email'), /^\d minutes before the outage began$/);
});

test('a name in more than one namespace is named with its namespace, and a person is asked to check first; a first suspect gets no advice', () => {
  assert.equal(deployLine(answered({ ...HELM, namespace: 'staging', namespaces: 2 })), HELM_SAID.replace('namespace shop): roll back that revision.',
    'namespace staging). Helm releases named email are in 2 namespaces: check this is the one that broke before rolling it back.'));
  assert.match(deployLine(answered({ ...ARGO, namespaces: 3 })), /\. Argo CD Applications named email are in 3 namespaces: check/);
  assert.match(deployLine(answered({ ...FLUX, namespaces: 2 })), /\. Flux objects named email are in 2 namespaces: check/);
  assert.equal(deployedWhen(answered({ ...FLUX, namespaces: 2 }), 'email'), null);
  const handed = { ...answered(HELM), verdict: { answer: null, causes: [{ service: 'email', confidence: 0.6 }] } };
  assert.equal(deployLine(handed), HELM_SAID.replace(': roll back that revision.', '.'));
  assert.equal(deployLine({ deploy: HELM }), HELM_SAID.replace(': roll back that revision.', '.'), 'no verdict, no advice');
  assert.equal(deployLine(answered({ ...HELM, namespaces: 0 })), HELM_SAID);
});

test('with no change seen, the line names every source that knows the service, and says a ConfigMap changed in place is not seen', () => {
  const none = (seen) => deployLine(answered({ service: 'email', began: BEGAN, at: null, seen }));
  assert.equal(none(['replicaset', 'argocd', 'flux', 'helm']), 'No new version of email was deployed in the 30 minutes before the outage began: '
    + 'kube-state-metrics shows no new ReplicaSet for it then (a return to an earlier version makes none, so it would not show); Argo CD counted '
    + 'no sync of it; Flux applied no new revision of it; Helm made no new revision of its release. Sherlog cannot see a ConfigMap changed in place.');
  assert.equal(none(['helm']), 'No new version of email was deployed in the 30 minutes before the outage began: Helm made no new revision of '
    + 'its release. Sherlog cannot see a ConfigMap changed in place.');
  assert.equal(none(undefined), none(['replicaset']), 'a run kept before the other kinds read only ReplicaSets');
});

test('the rollback request proposes undoing that change by its kind and revision, and says where Argo CD keeps the revision', () => {
  const issue = { key: 'INC-1', summary: 'Checkout is failing' };
  const proposed = (deploy) => toRollbackAdf(answered(deploy), issue).content[0].content.map((c) => c.text).join('');
  assert.equal(proposed(HELM), 'Proposed change: roll back email to its last good version: undo revision 7 of Helm release email (namespace shop), made at 05:39 UTC.');
  assert.equal(proposed(FLUX), `Proposed change: roll back email to its last good version: undo revision ${NEW_SHA} of Kustomization shop/email, applied by Flux at 05:36 UTC.`);
  assert.equal(proposed(ARGO), 'Proposed change: roll back email to its last good version: undo the Argo CD sync of Application email at 05:39 UTC '
    + "(Argo CD's metrics name no revision: the Application's history in Argo CD shows which).");
  assert.equal(proposed({ service: 'email', began: BEGAN, at: BEGAN - 250, replicaset: 'email-7c9d8f6b5d', namespace: 'shop' }),
    'Proposed change: roll back email to its last good version: undo the deploy of 05:39 UTC (ReplicaSet email-7c9d8f6b5d, namespace shop).');
  assert.equal(proposed({ service: 'email', began: BEGAN, at: BEGAN - 250, replicaset: null, namespace: null }),
    'Proposed change: roll back email to its last good version: undo the deploy of 05:39 UTC.');
  // nothing sure to undo: as before
  for (const deploy of [undefined, { ...HELM, namespaces: 2 }, { ...HELM, service: 'cart' }, { service: 'email', began: BEGAN, at: null, seen: ['helm'] }]) {
    assert.equal(proposed(deploy), 'Proposed change: roll back email to its last good version.');
  }
  for (const run of [{ deploy: HELM }, null, undefined]) assert.equal(changeToUndo(run), null);
  const request = toRollbackAdf(answered(HELM), issue).content.map((block) => (block.content || []).map((c) => c.text).join(''));
  assert.equal(request[2], `Which deploy: ${HELM_SAID}`);
  for (const text of [JSON.stringify(toAdf(answered(FLUX))), toText(answered(FLUX))]) assert.ok(text.includes(FLUX_SAID));
});

test('the deploy guard holds an answer the same way whatever kind of change was named', () => {
  for (const deploy of [ARGO, FLUX, HELM, undefined]) assert.equal(holds(answered(deploy), 'email'), true);
  assert.equal(holds({ ...answered(HELM), fixCheck: { cleared: true } }, 'email'), false);
});

// --- at run time --------------------------------------------------------------------------------------------------

/** Whether `url` asks for one of the four metrics the run reads for its 10 minutes. */
const QUERIES_ASKED = (url) => Object.values(QUERIES).includes(new URL(url).searchParams.get('query'));

test('after the verdict the run keeps the change named, from the same store, by the mapping in settings', async () => {
  const asked = [];
  const answers = storeOf({ helm: vectorOf([releaseRow('shop-email', 6, BEGAN - 7200), releaseRow('shop-email', 7, BEGAN - 250)]) }, asked);
  const get = async (url) => (QUERIES_ASKED(url) ? recorded(DEMO)(url) : answers(url));
  const store = { url: URL_, config: { queries: QUERIES, app_names: { email: 'shop-email' } } };
  const final = await runStore(store, END, answering('email', 'error_rate'), get, null, async () => {}, clock());
  assert.deepEqual(final.deploy, { ...HELM, release: 'shop-email' });
  assert.equal(deployLine(final), HELM_SAID.replace('release email', 'release shop-email'));
  assert.ok(asked.some((a) => a.query.includes('v1\\\\.shop-email\\\\.v')));
});

// --- settings and Test connection -------------------------------------------------------------------------------

test('the mapping in settings must name each service and the Kubernetes name it is deployed under', () => {
  const config = (app_names) => ({ url: URL_, config: { queries: QUERIES, app_names } });
  assert.deepEqual(cleanSettings(config({ email: 'shop-email' })).config.app_names, { email: 'shop-email' });
  assert.equal(cleanSettings(config(undefined)).config.app_names, undefined);
  const refusal = '"app_names" must map each service to the name of its Argo CD Application, Flux Kustomization or HelmRelease, or Helm '
    + 'release, in lower case, such as {"checkout": "shop-checkout"}.';
  for (const bad of [['shop-email'], 'shop-email', { email: 'Shop' }, { email: 7 }, { 'e"mail': 'shop' }]) {
    assert.throws(() => cleanSettings(config(bad)), { message: refusal }, JSON.stringify(bad));
    assert.deepEqual(problemsOf(config(bad)), { app_names: refusal });
  }
});

test('Test connection says of each kind whether the store has its metric, has not, or could not be asked', async () => {
  const asked = [];
  const get = storeOf({ replicaset: vectorOf([[{}, 41]]), argocd: () => vectorOf([[{}, 3]]), flux: vectorOf([]),
    helm: () => { throw new Error('the store answered 422'); } }, asked);
  const sources = await changeSources(URL_, END, get);
  assert.deepEqual(sources.map(({ kind, found }) => [kind, found]), [['replicaset', true], ['argocd', true], ['flux', false], ['helm', null]]);
  assert.deepEqual(asked.map((a) => a.query), ['count(kube_replicaset_created)', 'count(argocd_app_sync_total)',
    'count(gotk_resource_info{customresource_kind=~"Kustomization|HelmRelease"})', 'count(kube_secret_created{secret=~"sh\\\\.helm\\\\.release\\\\.v1\\\\..+"})']);
  assert.equal(sourcesLine(sources), 'Kubernetes ReplicaSets: found. Argo CD sync metrics: found. Flux revisions: not found. '
    + 'Helm release revisions: could not be read.');
});
