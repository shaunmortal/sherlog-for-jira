// Presets for the settings page: what sends metrics to the team's store, and the four PromQL queries that read it,
// each returning one series per service. Every metric name is the one its project documents:
// - cAdvisor (docs/storage/prometheus.md): container_cpu_usage_seconds_total, container_memory_working_set_bytes; a
//   container's own series only (image!=""), as kubernetes-mixin's recording rules read them.
// - kube-state-metrics (docs/metrics/workload/pod-metrics.md, replicaset-metrics.md): kube_pod_owner and
//   kube_replicaset_owner, joined pod -> ReplicaSet -> Deployment as kubernetes-mixin's
//   namespace_workload_pod:kube_pod_owner:relabel rule does. The service is the Deployment's name, the name the
//   deploy check looks for (src/deploys.js).
// - OpenTelemetry semantic conventions: http.server.request.duration (stable; a histogram in seconds, with
//   http.response.status_code), process.cpu.time and process.memory.usage, under the names OpenTelemetry's
//   Prometheus compatibility rules give them (dots to underscores, unit and _total suffixes; service.name as job).
// - Istio's standard metrics: istio_requests_total and istio_request_duration_milliseconds, by destination_workload
//   as the server's sidecar reports them (reporter="destination").
// A store is any that answers PromQL: Prometheus, Grafana Mimir, Grafana Cloud, Thanos or VictoriaMetrics.
// ponytail: a Kubernetes preset reads every Deployment in the cluster; past 80 the admin adds a namespace="…"
// matcher in the JSON. A namespace field is the upgrade if teams hit that.
import { METRICS, SettingsError, isLabelName } from './settings.js';

export const CUSTOM = 'custom';
// 4 samples at a 60 s interval (the OpenTelemetry SDK's export default, and Grafana Kubernetes Monitoring's scrape
// default), as Grafana's $__rate_interval does, so one late or missed sample leaves no gap in the 10 minutes read
const RATE = '4m';
const MB = 1048576;
const HTTP = 'http_server_request_duration_seconds';
const FIVE_XX = 'http_response_status_code=~"5.."';

/** Errors over all requests: 0, not missing, for a service that answered no error. */
const errorRatio = (errors, all) => `(${errors} or ${all} * 0) / ${all}`;

// each pod with the Deployment that owns it (through its ReplicaSet), in owner_name
const POD_DEPLOYMENT = 'max by (namespace, pod, owner_name) (label_replace(kube_pod_owner{owner_kind="ReplicaSet"}, '
  + '"replicaset", "$1", "owner_name", "(.*)") * on (namespace, replicaset) group_left (owner_name) topk by (namespace, '
  + 'replicaset) (1, max by (namespace, replicaset, owner_name) (kube_replicaset_owner{owner_kind="Deployment"})))';
/** `expr` summed per pod, then per Deployment, the Deployment's name in the "service" label. */
const perDeployment = (expr) => `sum by (service) (label_replace(sum by (namespace, pod) (${expr}) `
  + `* on (namespace, pod) group_left (owner_name) ${POD_DEPLOYMENT}, "service", "$1", "owner_name", "(.*)"))`;
const CONTAINER = '{container!="", image!=""}';
const CONTAINER_CPU = `${perDeployment(`rate(container_cpu_usage_seconds_total${CONTAINER}[${RATE}])`)} * 100`;
const CONTAINER_MEMORY = `${perDeployment(`container_memory_working_set_bytes${CONTAINER}`)} / ${MB}`;

const ISTIO = 'reporter="destination", destination_workload!="unknown"';
/** `expr` summed per Istio workload, its name in the "service" label. */
const perWorkload = (expr) => `sum by (service) (label_replace(${expr}, "service", "$1", "destination_workload", "(.*)"))`;

/** What sends metrics to the store. `label` is the label the queries read services by: `choose` when the admin picks it
    (the default first), else fixed by the queries themselves. */
export const PRESETS = [
  {
    id: 'kubernetes',
    name: 'Kubernetes: cAdvisor and kube-state-metrics, services with OpenTelemetry HTTP metrics',
    about: 'Each Deployment is a service. CPU and memory come from cAdvisor, matched to Deployments by kube-state-metrics '
      + '(kube-prometheus-stack, or Grafana Kubernetes Monitoring). Latency and errors come from your services\' '
      + 'OpenTelemetry HTTP server metrics (http.server.request.duration), scraped with namespace and pod labels, as '
      + 'the Prometheus Operator adds them.',
    label: 'service',
    choose: false,
    queries: () => ({
      latency_ms: `${perDeployment(`rate(${HTTP}_sum[${RATE}])`)} / ${perDeployment(`rate(${HTTP}_count[${RATE}])`)} * 1000`,
      error_rate: errorRatio(perDeployment(`rate(${HTTP}_count{${FIVE_XX}}[${RATE}])`), perDeployment(`rate(${HTTP}_count[${RATE}])`)),
      cpu_pct: CONTAINER_CPU,
      memory_mb: CONTAINER_MEMORY,
    }),
  },
  {
    id: 'istio',
    name: 'Kubernetes with Istio: Istio\'s request metrics, cAdvisor and kube-state-metrics',
    about: 'Each Deployment is a service. Latency and errors come from the Istio sidecar in front of each service '
      + '(istio_requests_total, istio_request_duration_milliseconds); CPU and memory from cAdvisor, matched to '
      + 'Deployments by kube-state-metrics. "Find who calls whom" reads the calls from the same Istio metrics.',
    label: 'service',
    choose: false,
    queries: () => ({
      latency_ms: `${perWorkload(`rate(istio_request_duration_milliseconds_sum{${ISTIO}}[${RATE}])`)} / `
        + perWorkload(`rate(istio_request_duration_milliseconds_count{${ISTIO}}[${RATE}])`),
      error_rate: errorRatio(perWorkload(`rate(istio_requests_total{${ISTIO}, response_code=~"5.."}[${RATE}])`),
        perWorkload(`rate(istio_requests_total{${ISTIO}}[${RATE}])`)),
      cpu_pct: CONTAINER_CPU,
      memory_mb: CONTAINER_MEMORY,
    }),
  },
  {
    id: 'opentelemetry',
    name: 'OpenTelemetry SDKs sending OTLP (Prometheus, Grafana Mimir, Grafana Cloud, VictoriaMetrics)',
    about: 'Latency and errors come from your services\' HTTP server metrics (http.server.request.duration), CPU and '
      + 'memory from their process metrics (process.cpu.time, process.memory.usage). Prometheus, Mimir and Grafana '
      + 'Cloud put service.name in the job label; VictoriaMetrics, started with -opentelemetry.usePrometheusNaming, '
      + 'in service_name: pick it below.',
    label: 'job',
    choose: true,
    queries: (label) => {
      const by = (expr) => `sum by (${label}) (${expr})`;
      const requests = by(`rate(${HTTP}_count[${RATE}])`);
      return {
        latency_ms: `${by(`rate(${HTTP}_sum[${RATE}])`)} / ${requests} * 1000`,
        error_rate: errorRatio(by(`rate(${HTTP}_count{${FIVE_XX}}[${RATE}])`), requests),
        cpu_pct: `${by(`rate(process_cpu_time_seconds_total[${RATE}])`)} * 100`,
        memory_mb: `${by('process_memory_usage_bytes')} / ${MB}`,
      };
    },
  },
];

/** Which preset settings' queries are, and the label they read services by: {id, label}. Anything else, every
    config saved before presets among them, is Custom. */
export function presetOf(config) {
  const label = config?.service_label;
  const queries = config?.queries ?? {};
  const preset = PRESETS.find((p) => (p.choose ? isLabelName(label) : label === p.label)
    && METRICS.every((m) => queries[m] === p.queries(label)[m]));
  return { id: preset?.id ?? CUSTOM, label: label ?? '' };
}

/** `config` (the settings' queries and options) read through preset `id`: its four queries, by `label` where the
    admin picks it (the preset's own without one), with calls, rename and deploy_label kept. Custom keeps the
    queries, which are the admin's own, and sets only the label. Throws a SettingsError for a label no query can
    group by. */
export function withPreset(config, id, label) {
  const preset = PRESETS.find((p) => p.id === id);
  if (!preset) return label === undefined ? config : { ...config, service_label: label };
  const by = preset.choose && label ? label : preset.label;
  if (!isLabelName(by)) {
    throw new SettingsError('service_label', `"${by}" is not a label name: use letters, digits and underscores, not `
      + 'starting with a digit, such as job or service_name.');
  }
  return { ...config, queries: preset.queries(by), service_label: by };
}
