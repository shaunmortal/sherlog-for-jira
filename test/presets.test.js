// The settings page's presets: each fills the four queries with PromQL in the metric names its project documents,
// summed by one service label, and settings saved before presets existed still read as Custom.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CUSTOM, PRESETS, presetOf, withPreset } from '../src/presets.js';
import { metricNamesOf } from '../src/labels.js';
import { TEMPLATE, SettingsError, cleanSettings } from '../src/settings.js';

const METRICS = ['latency_ms', 'error_rate', 'cpu_pct', 'memory_mb'];
const byId = Object.fromEntries(PRESETS.map((p) => [p.id, p]));
/** Every preset as the page fills it: with its own label, and a picked one where the admin picks it. */
const filled = PRESETS.flatMap((p) => (p.choose ? [p.label, 'service_name'] : [p.label]).map((label) => ({ preset: p, label, queries: p.queries(label) })));
const CADVISOR = ['container_cpu_usage_seconds_total', 'container_memory_working_set_bytes'];
const KSM = ['kube_pod_owner', 'kube_replicaset_owner'];
const OTEL_HTTP = ['http_server_request_duration_seconds_count', 'http_server_request_duration_seconds_sum'];

/** Whether every (, [, { and " in `promql` is closed, in order. */
function balanced(promql) {
  const open = [];
  const pairs = { ')': '(', ']': '[', '}': '{' };
  for (const ch of promql.replace(/"(?:[^"\\]|\\.)*"/g, '""')) {
    if ('([{'.includes(ch)) open.push(ch);
    else if (pairs[ch] && open.pop() !== pairs[ch]) return false;
  }
  return open.length === 0 && !/"/.test(promql.replace(/"(?:[^"\\]|\\.)*"/g, ''));
}

test('there are presets for Kubernetes, Kubernetes with Istio and OpenTelemetry, each with words saying what it reads', () => {
  assert.deepEqual(PRESETS.map((p) => p.id), ['kubernetes', 'istio', 'opentelemetry']);
  for (const p of PRESETS) {
    assert.ok(p.name.length > 10 && p.about.length > 50, `${p.id} says what it reads`);
    assert.ok(!PRESETS.some((q) => q !== p && q.name === p.name), `${p.id} has a name of its own`);
  }
});

test('every preset fills all four queries, and the settings check keeps them as they are', () => {
  for (const { preset, label, queries } of filled) {
    assert.deepEqual(Object.keys(queries).sort(), [...METRICS].sort(), preset.id);
    for (const m of METRICS) assert.ok(balanced(queries[m]), `${preset.id} ${m} has a bracket or quote left open: ${queries[m]}`);
    const config = withPreset({}, preset.id, label);
    assert.deepEqual(cleanSettings({ url: 'https://prom.example.com', config: JSON.stringify(config) }).config, config);
  }
});

test("every query's outermost sums are by the service label, so the store returns one series per service", () => {
  for (const { preset, label, queries } of filled) {
    for (const m of METRICS) {
      // the sums a ratio or a scale is made of: each top-level "sum by (…)" of the query
      const sums = [...queries[m].matchAll(/(?:^|[(/*] ?|or )sum by \(([^)]*)\)/g)].map((s) => s[1]);
      assert.ok(sums.length, `${preset.id} ${m} sums by something`);
      assert.ok(sums.includes(label), `${preset.id} ${m} sums by ${label}`);
    }
    // a service read by the Kubernetes presets is a Deployment, put in "service" by label_replace
    if (!preset.choose) assert.match(queries.cpu_pct, /label_replace\(.*"service", "\$1", "owner_name", "\(\.\*\)"\)\) \* 100$/);
  }
});

test('the presets read only the metric names their projects document', () => {
  const read = (id, label) => Object.values(byId[id].queries(label)).flatMap(metricNamesOf);
  const names = (id, label) => [...new Set(read(id, label))].sort();
  assert.deepEqual(names('kubernetes'), [...CADVISOR, ...OTEL_HTTP, ...KSM].sort());
  assert.deepEqual(names('istio'), [...CADVISOR, 'istio_request_duration_milliseconds_count', 'istio_request_duration_milliseconds_sum',
    'istio_requests_total', ...KSM].sort());
  assert.deepEqual(names('opentelemetry', 'job'), [...OTEL_HTTP, 'process_cpu_time_seconds_total', 'process_memory_usage_bytes'].sort());
});

test("an error rate is 5xx answers over all answers, and 0, not missing, for a service that answered none", () => {
  for (const { preset, queries } of filled) {
    const { error_rate: rate } = queries;
    assert.match(rate, /^\((.+) or (.+) \* 0\) \/ \2$/, `${preset.id}: (errors or all * 0) / all`);
    const [, errors, all] = /^\((.+) or (.+) \* 0\) \/ \2$/.exec(rate);
    assert.match(errors, /(http_response_status_code|response_code)=~"5\.\."/, preset.id);
    assert.equal(errors.replace(/, (http_response_status_code|response_code)=~"5\.\."|\{http_response_status_code=~"5\.\."\}/, ''), all, preset.id);
  }
});

test('latency is in milliseconds and memory in MB, whatever unit the metric has', () => {
  assert.match(byId.kubernetes.queries().latency_ms, /_seconds_count\[4m\]\).*\* 1000$/);
  assert.match(byId.opentelemetry.queries('job').latency_ms, /_seconds_count\[4m\]\)\) \* 1000$/);
  assert.match(byId.istio.queries().latency_ms, /_milliseconds_count\{[^}]*\}\[4m\]\), "service", "\$1", "destination_workload", "\(\.\*\)"\)\)$/);
  for (const { queries } of filled) {
    assert.match(queries.memory_mb, /_bytes.* \/ 1048576$/);
    assert.match(queries.cpu_pct, /_seconds_total.* \* 100$/);
  }
});

test('every rate spans 4 minutes, so a sample every 60 s (the OpenTelemetry SDK default) leaves no gap', () => {
  for (const { preset, queries } of filled) {
    const ranges = Object.values(queries).flatMap((q) => [...q.matchAll(/\[([^\]]+)\]/g)].map((r) => r[1]));
    assert.ok(ranges.length >= 3, preset.id);
    assert.deepEqual([...new Set(ranges)], ['4m'], preset.id);
  }
});

test('Istio is read where the server answered, and never for a workload Istio could not name', () => {
  for (const q of Object.values(byId.istio.queries()).slice(0, 2)) {
    for (const [selector] of q.matchAll(/istio_[a-z_]+\{[^}]*\}/g)) assert.match(selector, /reporter="destination", destination_workload!="unknown"/);
  }
});

test('settings saved before presets existed read as Custom, with their own label', () => {
  assert.deepEqual(presetOf(TEMPLATE), { id: CUSTOM, label: 'service' });
  assert.deepEqual(presetOf({ queries: { latency_ms: 'a', error_rate: 'b', cpu_pct: 'c', memory_mb: 'd' }, calls: { a: [], b: [] } }), { id: CUSTOM, label: '' });
  assert.deepEqual(presetOf(null), { id: CUSTOM, label: '' });
});

test("a preset's own queries read as that preset, and one edited query makes them Custom", () => {
  for (const { preset, label } of filled) {
    const config = withPreset({}, preset.id, label);
    assert.deepEqual(presetOf(config), { id: preset.id, label });
    assert.equal(presetOf({ ...config, queries: { ...config.queries, cpu_pct: `${config.queries.cpu_pct} / 2` } }).id, CUSTOM);
  }
  // the Kubernetes presets' queries put the service in "service" themselves: under another label they are Custom
  assert.equal(presetOf({ ...withPreset({}, 'kubernetes'), service_label: 'job' }).id, CUSTOM);
  assert.equal(presetOf({ ...withPreset({}, 'opentelemetry'), service_label: 'not a label' }).id, CUSTOM);
});

test('picking a preset keeps calls, rename and deploy_label, and its label is the default unless the admin picks one', () => {
  const kept = { calls: { cart: ['db'], db: [] }, rename: { 'cart-v2': 'cart' }, deploy_label: 'label_app' };
  const config = { ...TEMPLATE, ...kept };
  const otel = withPreset(config, 'opentelemetry');
  assert.deepEqual({ ...otel, queries: undefined, service_label: undefined }, { ...kept, queries: undefined, service_label: undefined });
  assert.equal(otel.service_label, 'job');
  assert.match(otel.queries.cpu_pct, /^sum by \(job\) /);
  const picked = withPreset(config, 'opentelemetry', 'service_name');
  assert.equal(picked.service_label, 'service_name');
  assert.match(picked.queries.memory_mb, /^sum by \(service_name\) \(process_memory_usage_bytes\)/);
  // a Kubernetes preset's label is its own, whatever is picked
  assert.equal(withPreset(config, 'istio', 'job').service_label, 'service');
  assert.deepEqual(config, { ...TEMPLATE, ...kept }); // nothing changed in place
});

test('a picked label no query can group by is refused beside the label field, in words that say what a label is', () => {
  for (const bad of ['service.name', '9lives', 'job"}) or vector(1']) {
    assert.throws(() => withPreset({}, 'opentelemetry', bad), (err) => err instanceof SettingsError && err.field === 'service_label'
      && err.message === `"${bad}" is not a label name: use letters, digits and underscores, not starting with a digit, such as job or service_name.`);
  }
});

test('Custom keeps the queries, which are the admin\'s own, and sets only the label picked', () => {
  const config = { ...TEMPLATE, calls: { a: [], b: [] } };
  assert.equal(withPreset(config, CUSTOM), config);
  assert.deepEqual(withPreset(config, CUSTOM, 'job'), { ...config, service_label: 'job' });
  assert.deepEqual(withPreset(config, CUSTOM, 'service.name'), { ...config, service_label: 'service.name' }); // a store's UTF-8 label
});
