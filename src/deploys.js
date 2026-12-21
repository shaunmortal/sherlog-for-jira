// Which deploy to roll back. After the verdict names a service, Sherlog asks the approved store what changed that
// service shortly before the outage began: four kinds of change, one query each, all four at once, each best effort.
// A store without a kind's metric answers its query with no series, so that kind says nothing: each is detected, none
// required.
// - A new ReplicaSet, from kube-state-metrics: kube_replicaset_created (a ReplicaSet's creation time; a Deployment
//   makes a new ReplicaSet for every new pod template) for the ReplicaSets its Deployment owns (kube_replicaset_owner),
//   or with "deploy_label" in settings those carrying the service's name in that label of kube_replicaset_labels (for
//   example label_app_kubernetes_io_name, once kube-state-metrics is started with it in --metric-labels-allowlist).
// - A sync by Argo CD: argocd_app_sync_total, "Counter for application sync history" (Argo CD's metrics docs), whose
//   labels are "namespace", "name", "project", "dest_server", "phase", "dry_run" (controller/metrics/metrics.go), and
//   which counts a sync once it completes (IncSync returns unless `state.Phase.Completed()`). Read every STEP_SECONDS
//   over the look-back: a sync is when the count rose, or its series first appeared. argocd_app_info names no
//   revision (its labels: "autosync_enabled", "repo", "dest_server", "dest_namespace", "sync_status", "health_status",
//   "hydrator_status", "operation", "phase"), so the line names none: Argo CD's history of the Application does.
// - A new revision applied by Flux: gotk_resource_info, which kube-state-metrics' custom resource state exports as Flux's
//   monitoring example configures it, with "revision" (a Kustomization's status.lastAppliedRevision, a HelmRelease's
//   chart version). A revision whose series first appears in the look-back is a new one. gotk_reconcile_condition is
//   not read: Flux v2.1.0 deprecated it "in favor of the gotk_resource_info", and its labels (kind, name, namespace,
//   type, status) name no revision.
// - A new Helm release revision: Helm keeps revision N of release R in the Secret sh.helm.release.v1.R.vN, so
//   kube-state-metrics' kube_secret_created says when each revision was made.
// The ReplicaSet is matched to a Deployment of exactly the service's name; the others to an Application, a Flux object
// or a release of that name, or of the name an admin maps the service to in settings ("app_names"). The change named is
// the one closest before the outage began, in the look-back before it or the slack after; a name in more than one
// namespace is named with its namespace, and the advice to roll back is left to a person.
// Not seen: a ConfigMap changed in place (kube-state-metrics says when one was made, and nothing of which service reads
// it, so Sherlog does not guess), a StatefulSet or a DaemonSet, and anything outside Kubernetes.
import { ALARM_SUSTAIN_TICKS, TICK_SECONDS, WINDOW_TICKS } from './engine/incident.js';
import { instantVector, rangeMatrix } from './instant.js';
import { clockTime } from './onset.js';
import { isKubernetesName, isLabelName } from './settings.js';

export const LOOK_BACK_MINUTES = 30; // a change longer than this before the outage is not named as its cause
// the start is read off readings 5 s apart, filled in between scrapes, so it can fall a little before the change that
// caused it: a change up to this long after it still counts
export const SLACK_SECONDS = 60;
export const STEP_SECONDS = 30; // Argo CD's and Flux's series are read this often: a scrape interval's worth
// a ReplicaSet made this soon after an Argo CD, Flux or Helm change is that change rolling out: the change is named
export const ROLLOUT_SECONDS = 120;
// of each kind's answer: one name has a handful of series (a revision, a phase or a namespace each)
// ponytail: past it the rest are not read; a store that sends more is matching more than one name
export const MAX_SERIES = 50;
const SERVICE_NAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/; // lower-case letters, digits and hyphens: safe inside a PromQL string
const REVISION = /^[\w.:@/+-]{1,120}$/; // a Git revision (main@sha1:…), an OCI digest or a chart's version, and no more
const ARGO_PHASES = ['Succeeded', 'Failed', 'Error']; // a sync is counted once it completes
const FLUX_KINDS = ['Kustomization', 'HelmRelease'];
const HELM_PREFIX = 'sh.helm.release.v1.';

/** When the outage began (unix seconds): the first of the readings that set off the alarm at tick `alarm` of the 10
    minutes ending at `end`. */
export function beganAt(alarm, end) {
  const first = alarm - (ALARM_SUSTAIN_TICKS - 1);
  return end - (WINDOW_TICKS - 1 - first) * TICK_SECONDS;
}

/** Whether `name` can be a service's name in a query. SERVICE_NAME is anchored with no nested repeat: linear time. */
const isServiceName = (name) => typeof name === 'string' && SERVICE_NAME.test(name);

/** PromQL for the creation time of each ReplicaSet of `service`: those its Deployment owns, or with `label` those
    carrying the service's name in that label. Null for a name or label that cannot go in a query. */
export function deployQuery(service, label = null) {
  if (!isServiceName(service) || (label !== null && !isLabelName(label))) return null;
  const its = label ? `kube_replicaset_labels{${label}="${service}"}` : `kube_replicaset_owner{owner_kind="Deployment",owner_name="${service}"}`;
  return `max by (namespace, replicaset) (kube_replicaset_created and on (namespace, replicaset) ${its})`;
}

/** A name inside a PromQL regular expression: its dots are dots. */
const literally = (name) => name.replaceAll('.', '\\\\.');

/** The name `service` is deployed under by Argo CD, Flux or Helm: the admin's mapping in settings, else its own. */
function deployedName(service, config) {
  const names = config?.app_names ?? {};
  return Object.hasOwn(names, service) ? names[service] : service;
}

/** Each kind's PromQL for `service`, {replicaset, argocd, flux, helm}, a kind null when its name cannot go in a query;
    null for a service name that cannot. `config` is the store's settings: deploy_label, and app_names, the name each
    service is deployed under by Argo CD, Flux or Helm when it is not its own. */
export function changeQueries(service, config = {}) {
  if (!isServiceName(service)) return null;
  const name = deployedName(service, config);
  const ok = isKubernetesName(name);
  return {
    replicaset: deployQuery(service, config?.deploy_label ?? null),
    argocd: ok ? `sum by (namespace, name, phase) (argocd_app_sync_total{name="${name}", dry_run!="true"})` : null,
    flux: ok ? 'max by (exported_namespace, name, customresource_kind, revision) '
      + `(gotk_resource_info{customresource_kind=~"${FLUX_KINDS.join('|')}", name="${name}"})` : null,
    helm: ok ? `kube_secret_created{secret=~"${literally(`${HELM_PREFIX}${name}`)}\\\\.v[0-9]+"}` : null,
  };
}

// the store's own words go into the comment and Rovo's text: only what Kubernetes, Git or Helm would give
const named = (v) => (isKubernetesName(v) ? v : null);
const isRevision = (v) => typeof v === 'string' && REVISION.test(v);
const oneOf = (list, v) => (list.includes(v) ? v : null);

/** The series of an answer Sherlog reads: objects only, at most MAX_SERIES. */
const seriesOf = (result) => result.filter((r) => r && typeof r === 'object').slice(0, MAX_SERIES);
/** A series' labels, {} when it has none. */
const labelsOf = (r) => r.metric ?? {};

/** How many namespaces a kind's series hold the name in, by the label that says which. */
const namespacesOf = (result, label) => new Set(result.map((r) => named(labelsOf(r)[label]))).size;

/** The times a range series changed: when it first appeared, and when its value rose. A series that stops and comes
    back lower is a counter that started again (its exporter restarted: Argo CD's counter is absent until the first
    sync it counts), so what it then holds, when above zero, rose since. A value that drops with no step missing is
    not read as one: summed over several exporters, one of them leaving looks the same. The range starts a step before
    the look-back, so a series there from its start is no change in it. */
function risesOf(values) {
  const points = (Array.isArray(values) ? values : []).filter(Array.isArray).map(([t, v]) => [Number(t), Number(v)])
    .filter(([t, v]) => Number.isFinite(t) && Number.isFinite(v));
  const restarted = (t, v, before, count) => t - before > STEP_SECONDS && v < count && v > 0;
  return points.filter(([t, v], i) => !i || v > points[i - 1][1] || restarted(t, v, ...points[i - 1])).map(([t]) => t);
}

/** Helm's revision of release `name` in a Secret named `secret`, or null when it is not one: a whole number from 1,
    written as Helm writes it. */
function helmRevision(secret, name) {
  const prefix = `${HELM_PREFIX}${name}.v`;
  if (typeof secret !== 'string' || !secret.startsWith(prefix)) return null;
  const n = Number(secret.slice(prefix.length));
  return Number.isInteger(n) && n > 0 && `${prefix}${n}` === secret ? String(n) : null;
}

/** Rows with a creation time, and how many namespaces they are in. */
const created = (rows) => {
  const kept = rows.filter((r) => r && Number.isFinite(r.at) && r.at > 0);
  return { rows: kept, namespaces: new Set(kept.map((r) => r.namespace)).size };
};

/** Each kind's changes from its answer, {rows: [{at, namespace, …}], namespaces}: `namespaces` is how many the store
    knows the name in (0: it does not know it). */
const READ = {
  replicaset: (result) => created(result.map((r) => ({ at: Number(r.value?.[1]), replicaset: named(labelsOf(r).replicaset),
    namespace: named(labelsOf(r).namespace) }))),
  argocd: (result) => ({
    rows: result.flatMap((r) => {
      const m = labelsOf(r);
      return risesOf(r.values).map((at) => ({ at, app: named(m.name), namespace: named(m.namespace), phase: oneOf(ARGO_PHASES, m.phase) }));
    }),
    namespaces: namespacesOf(result, 'namespace'),
  }),
  flux: (result) => ({
    rows: result.flatMap((r) => {
      const m = labelsOf(r);
      return isRevision(m.revision) ? risesOf(r.values).map((at) => ({ at, object: oneOf(FLUX_KINDS, m.customresource_kind), name: named(m.name),
        namespace: named(m.exported_namespace), revision: m.revision })) : [];
    }),
    namespaces: namespacesOf(result, 'exported_namespace'),
  }),
  helm: (result, name) => created(result.map((r) => {
    const revision = helmRevision(labelsOf(r).secret, name);
    return revision && { at: Number(r.value?.[1]), release: name, revision, namespace: named(r.metric.namespace) };
  })),
};
const RANGE = new Set(['argocd', 'flux']); // read as a range: a counter that rose, a series that appeared
const KINDS = Object.keys(READ);

/** Of one kind's changes, the newest in the look-back before `began` (or within the slack after it), with `namespaces`
    when the name is in more than one; {at: null} when the store knows the name but saw no change then; null when it
    does not know it. */
function newestBefore({ rows, namespaces }, began) {
  if (!namespaces) return null;
  const [newest] = rows.filter((r) => r.at <= began + SLACK_SECONDS && r.at >= began - LOOK_BACK_MINUTES * 60).sort((a, b) => b.at - a.at);
  if (!newest) return { at: null };
  return namespaces > 1 ? { ...newest, namespaces } : newest;
}

/** From kube_replicaset_created's answer: the newest ReplicaSet created in the look-back before `began` (or within the
    slack after it), {at, replicaset, namespace}, with `namespaces` when the name is in more than one; {at: null} when
    the service has ReplicaSets but none that new; null when the store knows none. */
export const rolloutBefore = (result, began) => newestBefore(READ.replicaset(seriesOf(result)), began);

/** Of the change each kind found ({kind, at, …}, `at` null for none), the one to name: the newest; but a ReplicaSet
    made up to ROLLOUT_SECONDS after an Argo CD, Flux or Helm change is that change rolling out, so the change is named.
    Null when none found one. */
export function closestChange(found) {
  const changes = found.filter((f) => f.at != null).sort((a, b) => b.at - a.at);
  const [newest] = changes;
  if (newest?.kind !== 'replicaset') return newest ?? null;
  return changes.find((c) => c.kind !== 'replicaset' && newest.at - c.at <= ROLLOUT_SECONDS) ?? newest;
}

/** One kind's change, {kind, at, …} or {kind, at: null}, or null when the store does not know the name or cannot be
    read (logged). Never throws. */
async function changeOf(kind, query, { url, get, began, end, name }) {
  if (!query) return null;
  const start = began - LOOK_BACK_MINUTES * 60 - STEP_SECONDS; // a step before the look-back: a series there already is not new
  try {
    const result = RANGE.has(kind) ? await rangeMatrix(url, query, start, Math.min(began + SLACK_SECONDS, end), STEP_SECONDS, get)
      : await instantVector(url, query, end, get);
    const newest = newestBefore(READ[kind](seriesOf(result), name), began);
    return newest && { kind, ...newest };
  } catch (err) {
    console.log(`sherlog ${kind} changes not read, so none is named from them`, err?.message ?? err);
    return null;
  }
}

/** What changed `service` in the look-back before `began`, read at `end` (the end of the 10 minutes, by when the store
    has seen it): {service, began, at, …} with its kind's fields (a ReplicaSet's have no `kind`), {service, began, at:
    null, seen} naming the kinds that know the service and saw no change of it, or null when none can say. `config` is
    the store's settings (deploy_label, app_names). Never throws. */
export async function deployOf(url, service, began, end, get, config = {}) {
  const queries = changeQueries(service, config);
  if (!queries) return null;
  const read = { url, get, began, end, name: deployedName(service, config) };
  const found = (await Promise.all(KINDS.map((kind) => changeOf(kind, queries[kind], read)))).filter(Boolean);
  if (!found.length) return null;
  const change = closestChange(found);
  if (!change) return { service, began, at: null, seen: found.map((f) => f.kind) };
  const { kind, ...rest } = change;
  return { service, began, ...(kind === 'replicaset' ? {} : { kind }), ...rest };
}

// --- Test connection: which kinds the store has ------------------------------------------------------------------

/** Each kind as Test connection names it, and the query that finds whether the store has its metric at all. */
const SOURCES = [
  ['replicaset', 'Kubernetes ReplicaSets', 'count(kube_replicaset_created)'],
  ['argocd', 'Argo CD sync metrics', 'count(argocd_app_sync_total)'],
  ['flux', 'Flux revisions', `count(gotk_resource_info{customresource_kind=~"${FLUX_KINDS.join('|')}"})`],
  ['helm', 'Helm release revisions', `count(kube_secret_created{secret=~"${literally(HELM_PREFIX)}.+"})`],
];

/** For Test connection: [{kind, words, found}] for each kind, `found` null when the store could not be asked. */
export function changeSources(url, at, get) {
  return Promise.all(SOURCES.map(async ([kind, words, query]) => {
    try {
      return { kind, words, found: (await instantVector(url, query, at, get)).length > 0 };
    } catch {
      return { kind, words, found: null };
    }
  }));
}

/** "Kubernetes ReplicaSets: found. Argo CD sync metrics: not found. …" */
export const sourcesLine = (sources) => sources
  .map(({ words, found }) => `${words}: ${found === null ? 'could not be read' : found ? 'found' : 'not found'}.`).join(' ');

// --- the words --------------------------------------------------------------------------------------------------

/** How long before the outage began a deploy went out: "6 minutes before the outage began", "as the outage began". */
function beforeOutage(d) {
  const minutes = Math.round((d.began - d.at) / 60);
  return minutes < 1 ? 'as the outage began' : `${minutes} minute${minutes === 1 ? '' : 's'} before the outage began`;
}

const inNamespace = (d, open = ', ', close = '') => (d.namespace ? `${open}namespace ${d.namespace}${close}` : '');
const fluxObject = (d) => `${d.object ?? 'Flux object'} ${d.namespace ? `${d.namespace}/` : ''}${d.name}`;
/** Each kind's words: what it did to the service, what changed (in brackets), what to roll back, what else shares its
    name, and what the rollback request undoes. */
const WORDS = {
  replicaset: {
    did: () => 'was deployed',
    about: (d) => (d.replicaset ? `ReplicaSet ${d.replicaset}${inNamespace(d)}` : null),
    undo: 'deploy',
    same: (d) => `Deployments named ${d.service}`,
    request: (d) => `the deploy of ${clockTime(d.at)}${d.replicaset ? ` (ReplicaSet ${d.replicaset}${inNamespace(d)})` : ''}`,
  },
  argocd: {
    did: () => 'was synced by Argo CD',
    about: (d) => `Application ${d.app}${inNamespace(d)}${d.phase && d.phase !== 'Succeeded' ? `, sync ${d.phase}` : ''}`,
    undo: 'sync',
    same: (d) => `Argo CD Applications named ${d.app}`,
    request: (d) => `the Argo CD sync of Application ${d.app} at ${clockTime(d.at)} (Argo CD's metrics name no revision: the `
      + "Application's history in Argo CD shows which)",
  },
  flux: {
    did: (d) => `was reconciled by Flux to revision ${d.revision}`,
    about: fluxObject,
    undo: 'revision',
    same: (d) => `Flux objects named ${d.name}`,
    request: (d) => `revision ${d.revision} of ${fluxObject(d)}, applied by Flux at ${clockTime(d.at)}`,
  },
  // a version of the service first seen in Datadog APM (src/datadog.js deployOfDatadog)
  datadog: {
    did: (d) => `started serving ${d.version ? `version ${d.version}` : 'a new version'}`,
    about: () => "Datadog APM's version tag",
    undo: 'deploy', // no `same`: Datadog names no namespace
    request: (d) => `${d.version ? `version ${d.version}` : 'the new version'} of ${d.service}, first serving requests at ${clockTime(d.at)}`,
  },
  helm: {
    did: (d) => `was deployed by Helm as revision ${d.revision}`,
    about: (d) => `release ${d.release}${inNamespace(d)}`,
    undo: 'revision',
    same: (d) => `Helm releases named ${d.release}`,
    request: (d) => `revision ${d.revision} of Helm release ${d.release}${inNamespace(d, ' (', ')')}, made at ${clockTime(d.at)}`,
  },
};
const wordsOf = (d) => WORDS[d.kind] ?? WORDS.replicaset; // a run kept before the other kinds has a ReplicaSet's
// what each kind says when it knows the service and saw no change of it
const NONE = {
  replicaset: 'kube-state-metrics shows no new ReplicaSet for it then (a return to an earlier version makes none, so it would not show)',
  argocd: 'Argo CD counted no sync of it',
  flux: 'Flux applied no new revision of it',
  helm: 'Helm made no new revision of its release',
};

/** The production deploy Teamwork Graph links to the root cause (src/teamwork-graph.js), as words and their links,
    [{text, href?}]: 'Deployed with PR #128 "Raise the pool size" (acme/payment, Ana Lee, deployed 7 minutes before
    the outage began), in deploy-prod #212 for DEV-41.' Without a pull request of its repository, the deploy alone. */
export function graphDeployParts(g) {
  const where = [{ text: ', in ' }, { text: g.name, href: g.url }, { text: ` for ${g.items.join(', ')}.` }];
  const more = g.more ? [{ text: ` ${g.more} more deploy${g.more === 1 ? '' : 's'} of ${g.service} went to production in those ${LOOK_BACK_MINUTES} minutes.` }] : [];
  const when = beforeOutage(g);
  if (!g.pr) return [{ text: `${g.service} was deployed to production ${when}` }, ...where, ...more];
  const { number, title, repo, author, url } = g.pr;
  const about = [repo, author, `deployed ${when}`].filter(Boolean).join(', ');
  return [{ text: 'Deployed with ' }, { text: number ? `PR #${number}` : 'a pull request', href: url },
    { text: `${title ? ` "${title}"` : ''} (${about})` }, ...where, ...more];
}

/** For the verdict's one line: when `service` was deployed, "6 minutes before the outage began". Null when Sherlog
    found no change of it, or its name is in more than one namespace (the deploy line then says which to check). */
export function deployedWhen(run, service) {
  const d = run?.deploy;
  return d && d.at != null && d.service === service && !d.namespaces ? beforeOutage(d) : null;
}

/** For the comment, the panel, Rovo and the rollback request: the change to roll back, or that there was none; null
    for a run whose store could not say. "Roll back that deploy" (or sync, or revision) only when the changed service
    is the answer and its name is in one namespace. */
export function deployLine(run) {
  const d = run?.deploy;
  if (!d) return null;
  if (d.at == null && d.kind === 'datadog') {
    return `No new version of ${d.service} started in the ${LOOK_BACK_MINUTES} minutes before the outage began: every version tag `
      + 'Datadog APM saw on its requests then had served requests before (a return to a version that served in the half hour before would not show).';
  }
  if (d.at == null) {
    return `No new version of ${d.service} was deployed in the ${LOOK_BACK_MINUTES} minutes before the outage began: `
      + `${(d.seen ?? ['replicaset']).map((kind) => NONE[kind]).join('; ')}. Sherlog cannot see a ConfigMap changed in place.`;
  }
  const words = wordsOf(d);
  const about = words.about(d);
  const said = `${d.service} ${words.did(d)} at ${clockTime(d.at)}, ${beforeOutage(d)}${about ? ` (${about})` : ''}`;
  if (d.namespaces) {
    return `${said}. ${words.same(d)} are in ${d.namespaces} namespaces: check this is the one that broke before rolling it back.`;
  }
  return said + (run.verdict?.answer === d.service ? `: roll back that ${words.undo}.` : '.');
}

/** For the rollback request's proposed change: the change to undo, by its kind and revision, "revision 7 of Helm
    release email (namespace shop), made at 05:39 UTC"; null unless the answer's own change is sure (deployedWhen). */
export function changeToUndo(run) {
  return deployedWhen(run, run?.verdict?.answer) ? wordsOf(run.deploy).request(run.deploy) : null;
}
