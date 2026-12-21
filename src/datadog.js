// Datadog, a second monitoring source beside a Prometheus-compatible store: the same four signals of each service read
// into the same sherlog-incident/1 document a store's are (src/engine/prometheus.js documentOf), so the engine, the
// checks, the calibration and everything after them read Datadog's 10 minutes exactly as a store's.
//
// Datadog's API ("Query timeseries points", https://docs.datadoghq.com/api/latest/metrics/, and the OpenAPI document
// of its API clients, .generator/schemas/v1/openapi.yaml):
//   GET https://api.<site>/api/v1/query?from=<s>&to=<s>&query=<metric query>
//   from: "Start of the queried time period, seconds since the Unix epoch"; to: "End of the queried time period,
//   seconds since the Unix epoch"; query: "Query string". Authenticated by the DD-API-KEY and DD-APPLICATION-KEY
//   headers; the application key needs the timeseries_query permission ("x-permission": timeseries_query). It answers
//     {"status": "ok", "res_type": "time_series", "query": "...", "from_date": <ms>, "to_date": <ms>, "group_by": [...],
//      "series": [{"metric": "...", "expression": "...", "scope": "service:cart", "tag_set": ["service:cart"],
//        "pointlist": [[<ms>, <value or null>], ...], "interval": ..., "length": ..., "start": <ms>, "end": <ms>,
//        "aggr": "avg", "unit": [...]}, ...]}
//   tag_set: "Unique tags identifying this series"; error: "Message indicating the errors if status is not `ok`". A
//   400 or 403 answers {"errors": ["..."]}; a 429 is "Too many requests", with X-RateLimit-Limit, X-RateLimit-Period,
//   X-RateLimit-Remaining and X-RateLimit-Reset ("Number of seconds until the current rate-limit period resets").
//   Datadog publishes no fixed limit for it: "The rate limits for endpoints vary and are included in the headers"
//   (https://docs.datadoghq.com/api/latest/rate-limits/). A run makes 4 queries, then 1 for the deploy check; the fix
//   check 8; Test connection 4.
// Datadog recommends its v2 POST /api/v2/query/timeseries over this one. v1 is read because a query here is one string
// with its arithmetic (errors / hits, * 1000), as an admin copies it from Datadog's own editor; v2 splits it into
// queries and formulas.
//
// Resampling. Datadog's default rollup for the API is 5 s for up to "Past 15 minutes"
// (https://docs.datadoghq.com/dashboards/functions/rollup/), the engine's tick, so 10 minutes come back in 5 s buckets;
// but there are points only where data was sent: APM's trace metrics every 10 s, the Agent's checks every 15 s. A
// straight line fills the ticks between two points up to DATADOG_GAPS.gap apart (one missing point of a 15 s check,
// never two), and the nearest point stands for a tick up to DATADOG_GAPS.edge from it; anything longer is refused rather
// than invented, as a store's is. The effect: a step between two points reads as a ramp over 2 or 3 ticks, so the
// alarm (3 ticks in a row) can fire up to one point (10-15 s) away from where a 5 s scrape puts it, and readings filled
// in vary less than measured ones, so a healthy baseline's spread is narrower and a change scores a higher z than the
// same change read every 5 s.
// Datadog's newest points arrive after a delay: a run reads LAG_SECONDS after its 10 minutes end (waiting for it if
// need be), and Test connection and the fix check read the 10 minutes that ended LAG_SECONDS ago.
import { MAX_SERVICES, METRICS, TICK_SECONDS, WINDOW_TICKS, checkCalls } from './engine/incident.js';
import { documentOf } from './engine/prometheus.js';
import { LOOK_BACK_MINUTES, SLACK_SECONDS } from './deploys.js';
import { datadogApi } from './settings.js';

export const LAG_SECONDS = 60; // ponytail: assumed, not measured; a live account says how late its newest points are
const MARGIN_SECONDS = 30; // read before and after the 10 minutes, so there is a point beyond each edge
export const DATADOG_GAPS = { gap: 30, edge: 15,
  advice: "Sherlog fills at most one missing Datadog point, so check the query returns this service's points every 10 to 15 s" };
export const READ_BUDGET_MS = 2 * 60 * 1000; // for the four queries: a slower Datadog is given up on
const WINDOW_SECONDS = WINDOW_TICKS * TICK_SECONDS;
const UNTAGGED = new Set(['', 'n/a']); // a group of points that carry no such tag: no service's
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,99}$/; // a version shown in a comment: only a plain name

/** A query as Datadog reads it: `$service` replaced by the service tag. */
export const queryOf = (template, tag) => template.replaceAll('$service', tag);

export function datadogUrl(site, query, from, to) {
  const params = new URLSearchParams({ from: String(Math.floor(from)), to: String(Math.ceil(to)), query });
  return `${datadogApi(site)}/api/v1/query?${params}`;
}

/** The value of tag `key` in a series' tag_set ("key:value"), or undefined. */
function tagOf(series, key) {
  const tags = series?.tag_set;
  if (!Array.isArray(tags)) return undefined;
  return tags.find((t) => typeof t === 'string' && t.startsWith(`${key}:`))?.slice(key.length + 1);
}

/** The series of a successful answer; `what` names the query in the refusal. */
function seriesOf(answer, what) {
  if (answer?.status !== 'ok' || !Array.isArray(answer.series)) {
    const said = typeof answer?.error === 'string' && answer.error ? `: ${answer.error.slice(0, 200)}` : '';
    throw new Error(`Datadog's answer to the ${what} query is not a successful one${said}`);
  }
  return answer.series;
}

/** A series' points [t (s), v] in time order; a null (an interval with no data) is no point. */
function pointsOf(series) {
  const points = series?.pointlist;
  if (!Array.isArray(points)) return [];
  return points.filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])).map(([t, v]) => [t / 1000, v])
    .sort((a, b) => a[0] - b[0]);
}

/** (service|metric) -> its points, from one answer. A series with no service tag is no service's and is left out, as
    is, with a call graph, a service outside it (`{*}` reads the whole account). */
function loadSeries(answer, metric, tag, services) {
  const out = new Map();
  for (const series of seriesOf(answer, metric)) {
    const service = tagOf(series, tag);
    if (service === undefined || UNTAGGED.has(service.toLowerCase()) || (services && !services.includes(service))) continue;
    const key = `${service}|${metric}`;
    if (out.has(key)) throw new Error(`two series for ${service} ${metric}: group the query by {$service} alone`);
    const points = pointsOf(series);
    if (points.length) out.set(key, points);
  }
  return out;
}

/** Each (service|metric)'s points in the 10 minutes ending at `end` (unix seconds), and the services each metric's query
    found: {series, found: {metric: [service]}}. `dd`: Datadog's settings (src/settings.js cleanDatadog); `get(url)`
    resolves to the parsed answer. Throws on the first query that fails, or once reading takes over READ_BUDGET_MS. */
export async function readDatadogSeries(dd, end, get, { clock = Date } = {}) {
  if (dd.calls) checkCalls(dd.calls);
  const services = dd.calls ? Object.keys(dd.calls) : null;
  const began = clock.now();
  const series = new Map();
  const found = {};
  for (const [read, metric] of METRICS.entries()) {
    if (clock.now() - began > READ_BUDGET_MS) {
      throw new Error(`Datadog took over ${READ_BUDGET_MS / 60_000} minutes for the first ${read} of ${METRICS.length} queries, so it was given up on`);
    }
    const url = datadogUrl(dd.site, queryOf(dd.queries[metric], dd.tag), end - WINDOW_SECONDS - MARGIN_SECONDS, end + MARGIN_SECONDS);
    const got = loadSeries(await get(url), metric, dd.tag, services);
    found[metric] = [...got.keys()].map((key) => key.split('|')[0]).sort();
    for (const [key, points] of got) series.set(key, points);
  }
  return { series, found };
}

/** The sherlog-incident/1 document of points read from Datadog, as a store's is made. */
export function datadogDocument(dd, series, end) {
  const services = new Set([...series.keys()].map((key) => key.split('|')[0])).size;
  if (services > MAX_SERVICES) {
    throw new Error(`Datadog returned ${services} services and Sherlog reads at most ${MAX_SERVICES}: narrow the queries' {*} to your `
      + 'system, such as {env:prod}, or list its services in "which service calls which"');
  }
  return documentOf({ calls: dd.calls ?? null }, series, end, DATADOG_GAPS);
}

/** The sherlog-incident/1 document Datadog holds for the 10 minutes ending at `end`. */
export async function readDatadog(dd, end, get, options) {
  return datadogDocument(dd, (await readDatadogSeries(dd, end, get, options)).series, end);
}

/** Wait, when need be, until Datadog has had LAG_SECONDS to receive the points of the 10 minutes ending at `end`. */
export async function settled(end, clock) {
  const wait = Math.min((end + LAG_SECONDS) * 1000 - clock.now(), LAG_SECONDS * 1000);
  if (wait > 0) await clock.sleep(wait);
}

// --- the deploy: a version first seen just before the outage ------------------------------------------------------
// Datadog's Deployment Tracking tells versions apart by the version tag of Unified Service Tagging ("The `version` tag
// is expected to change with each new application deployment") and shows "The times at which traces that correspond to
// this version were first and last seen". This reads the same from the requests each version served (DATADOG_VERSIONS),
// over the hour before the outage began: a version first seen in its last LOOK_BACK_MINUTES (or within SLACK_SECONDS
// after it began) started then, when the service had served requests before them. With no version tag, or no request
// in the half hour before, Datadog cannot say, and nothing is named.

/** When each version of `service` first served a request in the answer (unix seconds), by version. */
function firstSeen(answer, tag, service) {
  const firsts = new Map();
  for (const series of seriesOf(answer, 'versions')) {
    const version = tagOf(series, 'version');
    const at = pointsOf(series).find(([, v]) => v > 0)?.[0];
    if (tagOf(series, tag) !== service || version === undefined || at === undefined) continue;
    firsts.set(version, Math.min(at, firsts.get(version) ?? Infinity));
  }
  return firsts;
}

/** The newest version first seen in the look-back before `began`, {at, version} (version null when it is no plain
    name); {at: null} when every version seen then had served before it; null when Datadog cannot say. Requests with
    no version tag (Datadog groups them as N/A) are no version: they do not show that a tagged one served before, and
    when they started in the look-back and no tagged version did, a build Datadog cannot name may have: nothing is
    said. */
export function versionStarted(firsts, began) {
  const since = began - LOOK_BACK_MINUTES * 60;
  const seen = [...firsts].map(([version, at]) => ({ at, tagged: !UNTAGGED.has(version.toLowerCase()), version: VERSION.test(version) ? version : null }));
  if (!seen.some((v) => v.tagged && v.at < since)) return null; // no request before the look-back: a quiet service's version would look new
  const started = seen.filter((v) => v.at >= since && v.at <= began + SLACK_SECONDS).sort((a, b) => b.at - a.at);
  const newest = started.find((v) => v.tagged);
  if (newest) return { at: newest.at, version: newest.version };
  return started.length ? null : { at: null };
}

/** Whether a new version of `service` started serving in the look-back before `began`, read at `end`: {kind:
    'datadog', service, began, at, version}, with at null when none did, or null when Datadog cannot say (no versions
    query in settings, no version tag, or the read failed). Never throws. */
export async function deployOfDatadog(dd, service, began, end, get) {
  if (!dd.versions) return null;
  try {
    const answer = await get(datadogUrl(dd.site, queryOf(dd.versions, dd.tag), began - 2 * LOOK_BACK_MINUTES * 60, end));
    const started = versionStarted(firstSeen(answer, dd.tag, service), began);
    return started && { kind: 'datadog', service, began, ...started };
  } catch (err) {
    console.log('sherlog Datadog versions not read, so no deploy is named', err?.message ?? err);
    return null;
  }
}
