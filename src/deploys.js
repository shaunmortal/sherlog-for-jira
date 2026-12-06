// Which deploy to roll back. After the verdict names a service, Sherlog asks the approved store whether that service
// was deployed shortly before the outage began: kube-state-metrics' kube_replicaset_created (a ReplicaSet's creation
// time; a Deployment makes a new ReplicaSet for every new pod template) for the ReplicaSets its Deployment owns
// (kube_replicaset_owner). One instant query, best effort: a store without these metrics, or a Deployment under
// another name, says nothing rather than something false.
// The service is matched to a Deployment of exactly its name, in any namespace: when that name is in more than one,
// the line names the namespace and leaves the advice to roll back to a person. A team whose Deployments are named
// otherwise sets "deploy_label" in settings: a label of kube_replicaset_labels that holds the service name (for
// example label_app_kubernetes_io_name, once kube-state-metrics is started with it in --metric-labels-allowlist).
// ponytail: only a new ReplicaSet counts. A rollback to an earlier revision reuses its old ReplicaSet, and a
// StatefulSet, a DaemonSet, a config change that leaves the pod template alone and anything outside Kubernetes are
// not seen: add kube_deployment_metadata_generation and its siblings when a team needs them.
import { ALARM_SUSTAIN_TICKS, TICK_SECONDS, WINDOW_TICKS } from './engine/incident.js';
import { instantVector } from './instant.js';
import { clockTime } from './onset.js';
import { isLabelName } from './settings.js';

export const LOOK_BACK_MINUTES = 30; // a deploy longer than this before the outage is not named as its cause
// the start is read off readings 5 s apart, filled in between scrapes, so it can fall a little before the deploy that
// caused it: a ReplicaSet created up to this long after it still counts
export const SLACK_SECONDS = 60;
const SERVICE_NAME = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/; // lower-case letters, digits and hyphens: safe inside a PromQL string
const KUBERNETES_NAME = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/; // what a ReplicaSet or a namespace can be called

/** When the outage began (unix seconds): the first of the readings that set off the alarm at tick `alarm` of the 10
    minutes ending at `end`. */
export function beganAt(alarm, end) {
  const first = alarm - (ALARM_SUSTAIN_TICKS - 1);
  return end - (WINDOW_TICKS - 1 - first) * TICK_SECONDS;
}

/** PromQL for the creation time of each ReplicaSet of `service`: those its Deployment owns, or with `label` those
    carrying the service's name in that label. Null for a name or label that cannot go in a query. */
export function deployQuery(service, label = null) {
  // SERVICE_NAME is anchored with no nested repeat, so it takes time linear in the name
  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
  if (typeof service !== 'string' || !SERVICE_NAME.test(service) || (label !== null && !isLabelName(label))) return null;
  const its = label ? `kube_replicaset_labels{${label}="${service}"}` : `kube_replicaset_owner{owner_kind="Deployment",owner_name="${service}"}`;
  return `max by (namespace, replicaset) (kube_replicaset_created and on (namespace, replicaset) ${its})`;
}

// the store's own words go into the comment and Rovo's text: only what Kubernetes itself would accept as a name
const named = (v) => (typeof v === 'string' && KUBERNETES_NAME.test(v) ? v : null);

/** From the query's answer: the newest ReplicaSet created in the look-back before `began` (or within the slack after
    it), {at, replicaset, namespace}, with `namespaces` when the name is in more than one; {at: null} when the
    service has ReplicaSets but none that new; null when the store knows none. */
export function rolloutBefore(result, began) {
  const sets = result.map((r) => ({ at: Number(r?.value?.[1]), replicaset: named(r?.metric?.replicaset), namespace: named(r?.metric?.namespace) }))
    .filter((r) => Number.isFinite(r.at) && r.at > 0);
  if (!sets.length) return null;
  const [newest] = sets.filter((r) => r.at <= began + SLACK_SECONDS && r.at >= began - LOOK_BACK_MINUTES * 60).sort((a, b) => b.at - a.at);
  if (!newest) return { at: null };
  const namespaces = new Set(sets.map((r) => r.namespace)).size;
  return namespaces > 1 ? { ...newest, namespaces } : newest;
}

/** Whether `service` was deployed in the look-back before `began`, read at `end` (the end of the 10 minutes, by
    when kube-state-metrics has seen it): {service, began, at, replicaset, namespace}, {service, began, at: null}
    when it was not, or null when the store cannot say. Never throws. */
export async function deployOf(url, service, began, end, get, label = null) {
  const query = deployQuery(service, label ?? null);
  if (!query) return null;
  try {
    const rollout = rolloutBefore(await instantVector(url, query, end, get), began);
    return rollout && { service, began, ...rollout };
  } catch (err) {
    console.log('sherlog deploys not read, so none is named', err?.message ?? err);
    return null;
  }
}

/** How long before the outage began a deploy went out: "6 minutes before the outage began", "as the outage began". */
function beforeOutage(d) {
  const minutes = Math.round((d.began - d.at) / 60);
  return minutes < 1 ? 'as the outage began' : `${minutes} minute${minutes === 1 ? '' : 's'} before the outage began`;
}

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
    found no new deploy of it, or its name is in more than one namespace (the deploy line then says which to check). */
export function deployedWhen(run, service) {
  const d = run?.deploy;
  return d && d.at != null && d.service === service && !(d.namespaces > 1) ? beforeOutage(d) : null;
}

/** For the comment, the panel, Rovo and the rollback request: the deploy to roll back, or that there was none; null
    for a run whose store could not say. "Roll back that deploy" only when the deployed service is the answer and its
    name is in one namespace. */
export function deployLine(run) {
  const d = run?.deploy;
  if (!d) return null;
  if (d.source === 'datadog') return datadogDeployLine(d, run.verdict?.answer);
  if (d.at == null) {
    return `No new version of ${d.service} was deployed in the ${LOOK_BACK_MINUTES} minutes before the outage began: `
      + 'kube-state-metrics shows no new ReplicaSet for it then (a return to an earlier version makes none, so it would not show).';
  }
  const when = beforeOutage(d);
  const which = d.replicaset ? ` (ReplicaSet ${d.replicaset}${d.namespace ? `, namespace ${d.namespace}` : ''})` : '';
  const said = `${d.service} was deployed at ${clockTime(d.at)}, ${when}${which}`;
  if (d.namespaces > 1) {
    return `${said}. Deployments named ${d.service} are in ${d.namespaces} namespaces: check this is the one that broke before rolling it back.`;
  }
  return said + (run.verdict?.answer === d.service ? ': roll back that deploy.' : '.');
}

/** The deploy line of a run read from Datadog, whose deploy is a version first seen (src/datadog.js deployOfDatadog). */
function datadogDeployLine(d, answer) {
  if (d.at == null) {
    return `No new version of ${d.service} started in the ${LOOK_BACK_MINUTES} minutes before the outage began: every version tag `
      + 'Datadog APM saw on its requests then had served requests before (a return to a version that served in the half hour before would not show).';
  }
  const said = `${d.service}${d.version ? ` version ${d.version}` : "'s newest version"} served its first request at ${clockTime(d.at)}, `
    + `${beforeOutage(d)} (Datadog APM's version tag)`;
  return said + (answer === d.service ? ': roll back that deploy.' : '.');
}
