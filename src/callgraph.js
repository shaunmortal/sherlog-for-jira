// The call graph, found by itself. With no `calls` in settings, Sherlog asks the approved store who calls whom before
// it falls back to no graph: the service-graph metric the OpenTelemetry Collector's servicegraph connector and Grafana
// Tempo's metrics-generator both write (traces_service_graph_request_total, labels client and server), then Istio's
// istio_requests_total by source and destination workload. One instant query each, over the last hour.
// The graph is kept over the services the store's metric queries return: a service-graph node with no metrics (the
// "user" a service graph puts in front of an entry point, a database seen only as a peer) is left out with its calls.
// ponytail: no bridging through a left-out node, and one exact metric name each (an exporter's namespace prefix is
// not looked for). Add both when a team's store needs them.
import { CALLS, checkCalls } from './engine/incident.js';
import { instantVector } from './instant.js';

const HOUR = '1h'; // calls seen in the hour before the incident's 10 minutes end
const MAX_NAMES_SHOWN = 5;
const MAX_NAME_CHARS = 60; // of a name the store uses, as the settings page shows it
const SHOWN_NAME = /^[A-Za-z0-9._:-]+$/; // a store's own name is shown to the admin only when it is a plain name

/** Where calls are looked for, in order: the metric, its caller and callee labels, and the query. */
export const SOURCES = [
  { metric: 'traces_service_graph_request_total', caller: 'client', callee: 'server',
    query: `sum by (client, server) (increase(traces_service_graph_request_total[${HOUR}])) > 0` },
  // Istio writes "unknown" where it could not tell the workload
  { metric: 'istio_requests_total', caller: 'source_workload', callee: 'destination_workload',
    query: 'sum by (source_workload, destination_workload) (increase(istio_requests_total{source_workload!="unknown",'
      + `destination_workload!="unknown"}[${HOUR}])) > 0` },
];

/** [caller, callee] for each series of an instant vector, named through the settings' `rename` as the metric
    queries' services are; a service calling itself is left out. */
export function edgesOf(result, source, rename = {}) {
  const name = (raw) => (typeof raw === 'string' && Object.hasOwn(rename, raw) ? rename[raw] : raw);
  return result.map((r) => [name(r?.metric?.[source.caller]), name(r?.metric?.[source.callee])])
    .filter(([from, to]) => typeof from === 'string' && typeof to === 'string' && from !== to);
}

/** The call graph over `services`: each one with the services it calls among them. */
export function callsOver(edges, services) {
  const known = new Set(services);
  return Object.fromEntries(services.map((s) => [s,
    [...new Set(edges.filter(([from, to]) => from === s && known.has(to)).map(([, to]) => to))]]));
}

const count = (calls) => Object.values(calls).reduce((n, callees) => n + callees.length, 0);

/** Who calls whom among `services` (the ones the store's metric queries return), from the store's own service-graph
    metrics at `end`: {calls, metric, edges, services} once a source has a call between two of them. A source whose
    names match none of them gives {calls: null, metric, edges, names} (settings then says which names to map); null
    when no source has a call at all. A source that cannot be read is skipped. Throws only when `services` cannot be
    a call graph (a name the engine refuses, fewer than 2 or more than 80): the run's own check then says the same. */
export async function findGraph(url, services, end, get, rename = {}) {
  let unmatched = null;
  for (const source of SOURCES) {
    let edges;
    try {
      edges = edgesOf(await instantVector(url, source.query, end, get), source, rename);
    } catch (err) {
      console.log('sherlog call graph not read from', source.metric, err?.message ?? err);
      continue;
    }
    if (!edges.length) continue;
    const calls = callsOver(edges, services);
    if (count(calls)) {
      checkCalls(calls);
      return { calls, metric: source.metric, edges: count(calls), services: services.length };
    }
    const names = [...new Set(edges.flat())].filter((n) => SHOWN_NAME.test(n)).sort().slice(0, MAX_NAMES_SHOWN).map((n) => n.slice(0, MAX_NAME_CHARS));
    unmatched ??= { calls: null, metric: source.metric, edges: edges.length, names };
  }
  return unmatched;
}

const same = (a, b) => Object.keys(a).length === Object.keys(b).length
  && Object.keys(a).every((s) => Object.hasOwn(b, s) && a[s].length === b[s].length && a[s].every((c) => b[s].includes(c)));

/** The document with the graph found for its services. A found graph that is exactly the shop's own leaves the
    document as it was: the engine then reads the shop as it always has, on that same graph. */
export function withGraph(doc, calls) {
  return !doc.calls && same(calls, CALLS) ? doc : { ...doc, calls };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What a run keeps of a found graph, never the graph itself: found, not given, from which metric, how large. */
export const foundSummary = (found) => ({ source: 'found', metric: found.metric, edges: found.edges, services: found.services });

/** For the panel, the comment and Rovo: where a run's call graph came from when nobody wrote it; else null. */
export function graphLine(graph) {
  if (graph?.source !== 'found') return null;
  return `Call graph found by itself from the store's service-graph metrics (${graph.metric}): `
    + `${plural(graph.edges, 'call')} between ${plural(graph.services, 'service')}. None was written in settings.`;
}

/** For the settings page, when "Find who calls whom" fills nothing: why, and what to do. */
export function graphMissing(found, services) {
  if (!found) {
    return `No service-graph metrics in this store: Sherlog looked for ${SOURCES.map((s) => s.metric).join(' and ')} `
      + 'over the last hour. Write "calls" by hand, or leave it out.';
  }
  return `${found.metric} has ${plural(found.edges, 'call')}, but none between two of the services your queries return `
    + `(${services.slice(0, MAX_NAMES_SHOWN).join(', ')}${services.length > MAX_NAMES_SHOWN ? ', …' : ''}). `
    + `${found.names.length ? `Its names are, for example, ${found.names.join(', ')}: map them` : 'Map its names'} to yours in "rename", then try again.`;
}
