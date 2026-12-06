// The team's monitoring store, as a Jira admin saves it on the settings page: checked before it is kept, and the
// template the page starts from. The store's token is kept apart, as a Forge secret, and never sent back to a page.

export const DEMO_URL = 'https://sherlog-jade.vercel.app/demo/prometheus';
export const METRICS = ['latency_ms', 'error_rate', 'cpu_pct', 'memory_mb'];
const MAX_URL_CHARS = 500;
const LABEL_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/; // a Prometheus label name
const KUBERNETES_NAME = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/; // what Kubernetes calls an object: safe in a PromQL string

/** Whether `label` can be the optional "deploy_label": the kube_replicaset_labels label that holds a service's
    name, for teams whose Deployments are not named as their services are (src/deploys.js). */
export const isLabelName = (label) => typeof label === 'string' && LABEL_NAME.test(label);

/** Whether `name` is one Kubernetes could give an object: a ReplicaSet, a namespace, an Argo CD Application, a Flux
    object or a Helm release (src/deploys.js). */
export const isKubernetesName = (name) => typeof name === 'string' && KUBERNETES_NAME.test(name);

/** A starting point in common Prometheus names; each query must return one series per service. */
export const TEMPLATE = {
  queries: {
    latency_ms: 'sum by (service) (rate(http_server_request_duration_seconds_sum[1m])) / sum by (service) (rate(http_server_request_duration_seconds_count[1m])) * 1000',
    // `or ... * 0`: a service that never answered a 5xx has no such series, and its error rate is 0, not missing
    error_rate: '(sum by (service) (rate(http_server_request_duration_seconds_count{http_response_status_code=~"5.."}[1m])) or sum by (service) (rate(http_server_request_duration_seconds_count[1m])) * 0) / sum by (service) (rate(http_server_request_duration_seconds_count[1m]))',
    cpu_pct: 'sum by (service) (rate(process_cpu_seconds_total[1m])) * 100',
    memory_mb: 'sum by (service) (process_resident_memory_bytes) / 1048576',
  },
  service_label: 'service',
};

/** The LogQL each service's log lines are read with, `$service` its name (src/loki.js). Loki 3 gives every stream a
    service_name label. The line filter is wider than what is kept: every line the engine of record's level rule
    could call WARN or ERROR passes it (src/loki.js levelOf), and INFO lines are dropped after. */
export const LOG_TEMPLATE = '{service_name="$service"} |~ "(?i)err|warn|exception|fatal|panic|fail|timeout|timed out|refused|unavailable|retry|severe|crit"';
const MAX_LOG_QUERY_CHARS = 1000;

const HEALTHY_MINUTES_BEFORE = 5; // Sherlog reads 10 minutes; the first 5 set what normal looks like

/** The end of the 10 minutes read for an incident that started `minutesAgo`: 5 healthy minutes before it and 5
    after. Undefined (the 10 minutes before now) when it started just now. */
export function windowEnd(minutesAgo, nowSeconds = Date.now() / 1000) {
  return minutesAgo > HEALTHY_MINUTES_BEFORE ? nowSeconds - (minutesAgo - HEALTHY_MINUTES_BEFORE) * 60 : undefined;
}

/** A setting refused, with the field it is about (url, config for JSON that does not parse, queries, service_label,
    deploy_label, app_names, lokiUrl or lokiQuery), so the settings page shows the reason beside that field. */
export class SettingsError extends Error {
  constructor(field, message) {
    super(message);
    this.field = field;
  }
}

const trimmed = (raw) => String(raw ?? '').trim().replace(/\/+$/, '');
const isHttps = (url) => /^https:\/\/[^\s/@]+(\/\S*)?$/.test(url) && url.length <= MAX_URL_CHARS;

/** The store URL as kept. Throws a SettingsError with a reason a person can act on. */
export function cleanUrl(raw) {
  const url = trimmed(raw);
  if (!url) throw new SettingsError('url', 'Give the URL of your Prometheus-compatible store, or use the demo store.');
  if (!isHttps(url)) throw new SettingsError('url', 'The store URL must start with https:// and hold no user name or password.');
  return url;
}

/** The optional Loki as kept, {url, query}, or null when no Loki URL is given. Throws a SettingsError. */
export function cleanLoki(rawUrl, rawQuery) {
  const url = trimmed(rawUrl);
  if (!url) return null;
  if (!isHttps(url)) throw new SettingsError('lokiUrl', 'The Loki URL must start with https:// and hold no user name or password.');
  if (url.includes('/loki/api/')) throw new SettingsError('lokiUrl', "Give Loki's base URL, without /loki/api/v1: Sherlog adds it.");
  const query = String(rawQuery ?? '').trim();
  if (!query.includes('$service')) {
    throw new SettingsError('lokiQuery', "Give the LogQL with $service where each service's name goes, such as {service_name=\"$service\"}.");
  }
  if (!query.startsWith('{')) throw new SettingsError('lokiQuery', 'The LogQL must start with a stream selector in braces, such as {service_name="$service"}.');
  if (query.length > MAX_LOG_QUERY_CHARS) throw new SettingsError('lokiQuery', `The LogQL must be at most ${MAX_LOG_QUERY_CHARS} characters.`);
  return { url, query };
}

/** The queries and options as kept, from JSON text or an object. Throws a SettingsError. */
export function cleanConfig(raw) {
  let config = raw;
  if (typeof config === 'string') {
    try {
      config = JSON.parse(config);
    } catch {
      throw new SettingsError('config', 'The queries are not valid JSON.');
    }
  }
  const queries = config?.queries || {};
  const missing = METRICS.filter((m) => typeof queries[m] !== 'string' || !queries[m].trim());
  if (missing.length) throw new SettingsError('queries', `Give a PromQL query for ${missing.join(', ')}.`);
  if (config.deploy_label != null && !isLabelName(config.deploy_label)) {
    throw new SettingsError('deploy_label', '"deploy_label" must be a label name of kube_replicaset_labels, such as label_app_kubernetes_io_name.');
  }
  // the name each service is deployed under by Argo CD, Flux or Helm, when it is not its own (src/deploys.js)
  const names = config.app_names;
  if (names !== undefined && !(names && typeof names === 'object' && !Array.isArray(names)
    && Object.entries(names).every(([service, name]) => isKubernetesName(service) && isKubernetesName(name)))) {
    throw new SettingsError('app_names', '"app_names" must map each service to the name of its Argo CD Application, Flux Kustomization '
      + 'or HelmRelease, or Helm release, in lower case, such as {"checkout": "shop-checkout"}.');
  }
  return config;
}

const OPT_INS = ['nothingStandsOut', 'gateFailsClosed', 'gateSeparateDuties'];

/** Settings as they will be kept: {url, config, auto, demo}, and each opt-in as `true` when turned on:
    `nothingStandsOut`, a run where nothing stands out then ends there, Claude not asked (src/nothing-stands-out.js);
    `gateFailsClosed` and `gateSeparateDuties`, the resolve gate's stricter mode (src/gate.js gateMode); and `loki`,
    {url, query}, when a team store's logs are to be read from Loki too (src/loki.js). Throws a SettingsError with a
    reason a person can act on. */
export function cleanSettings(input) {
  const url = cleanUrl(input?.url);
  const auto = input?.auto !== false;
  // only those turned on, so settings kept before an opt-in existed stay as they were
  const on = Object.fromEntries(OPT_INS.filter((key) => input?.[key] === true).map((key) => [key, true]));
  if (url === DEMO_URL) return { url, config: null, auto, demo: true, ...on }; // the demo store has no logs
  const loki = cleanLoki(input?.lokiUrl, input?.lokiQuery);
  return { url, config: cleanConfig(input?.config), auto, demo: false, ...on, ...(loki ? { loki } : {}) };
}

/** Every reason settings as typed cannot be kept, by field ({url: '…', queries: '…'}), for the settings page to show
    each beside its field; empty when they can be saved. The same checks as cleanSettings. */
export function problemsOf(input) {
  const problems = {};
  const check = (clean, value) => {
    try {
      return clean(value);
    } catch (err) {
      problems[err.field] = err.message;
      return null;
    }
  };
  if (check(cleanUrl, input?.url) !== DEMO_URL) {
    check(cleanConfig, input?.config);
    check(() => cleanLoki(input?.lokiUrl, input?.lokiQuery));
  }
  return problems;
}

/** Whether a new work item is an incident: an Incident work type, or anything labelled incident. */
export function isIncident(fields) {
  if (/incident/i.test(fields?.issuetype?.name || '')) return true;
  return (fields?.labels || []).some((label) => String(label).toLowerCase() === 'incident');
}

/** The store's Authorization header: `user:password` as Basic auth (Grafana Cloud: the instance ID and an access
    policy token), anything else as a bearer token. */
export function authHeader(token) {
  if (!token) return {};
  return token.includes(':') ? { Authorization: `Basic ${Buffer.from(token).toString('base64')}` } : { Authorization: `Bearer ${token}` };
}
