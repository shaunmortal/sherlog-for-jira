// The team's monitoring store, as a Jira admin saves it on the settings page: checked before it is kept, and the
// template the page starts from. The store's token is kept apart, as a Forge secret, and never sent back to a page.

export const DEMO_URL = 'https://sherlog-jade.vercel.app/demo/prometheus';
const METRICS = ['latency_ms', 'error_rate', 'cpu_pct', 'memory_mb'];
const MAX_URL_CHARS = 500;

/** A starting point in common Prometheus names; each query must return one series per service. */
export const TEMPLATE = {
  queries: {
    latency_ms: 'sum by (service) (rate(http_server_request_duration_seconds_sum[1m])) / sum by (service) (rate(http_server_request_duration_seconds_count[1m])) * 1000',
    error_rate: 'sum by (service) (rate(http_server_request_duration_seconds_count{http_response_status_code=~"5.."}[1m])) / sum by (service) (rate(http_server_request_duration_seconds_count[1m]))',
    cpu_pct: 'sum by (service) (rate(process_cpu_seconds_total[1m])) * 100',
    memory_mb: 'sum by (service) (process_resident_memory_bytes) / 1048576',
  },
  service_label: 'service',
};

/** Settings as they will be kept: {url, config, auto, demo}. Throws with a reason a person can act on. */
export function cleanSettings(input) {
  const url = String(input?.url ?? '').trim().replace(/\/+$/, '');
  if (!url) throw new Error('Give the URL of your Prometheus-compatible store, or use the demo store.');
  if (!/^https:\/\/[^\s/@]+(\/\S*)?$/.test(url) || url.length > MAX_URL_CHARS) {
    throw new Error('The store URL must start with https:// and hold no user name or password.');
  }
  const auto = input?.auto !== false;
  if (url === DEMO_URL) return { url, config: null, auto, demo: true };
  let config = input?.config;
  if (typeof config === 'string') {
    try {
      config = JSON.parse(config);
    } catch {
      throw new Error('The queries are not valid JSON.');
    }
  }
  const queries = config?.queries || {};
  const missing = METRICS.filter((m) => typeof queries[m] !== 'string' || !queries[m].trim());
  if (missing.length) throw new Error(`Give a PromQL query for ${missing.join(', ')}.`);
  return { url, config, auto, demo: false };
}

/** Whether a new work item is an incident: an Incident work type, or anything labelled incident. */
export function isIncident(fields) {
  if (/incident/i.test(fields?.issuetype?.name || '')) return true;
  return (fields?.labels || []).some((label) => String(label).toLowerCase() === 'incident');
}
