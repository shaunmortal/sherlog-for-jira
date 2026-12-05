// The settings page's service-label picker: the label names on the series the queries read, from the store's
// GET /api/v1/labels, answered here as Prometheus answers it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { labelNamesOf, labelsUrl, metricNamesOf, storeLabels } from '../src/labels.js';
import { TEMPLATE } from '../src/settings.js';

const NOW = 1_800_000_000;

test('the metric names a query reads leave out functions, label names, strings, ranges and numbers', () => {
  assert.deepEqual(metricNamesOf(TEMPLATE.queries.error_rate), ['http_server_request_duration_seconds_count']);
  assert.deepEqual(metricNamesOf('sum by (job) (rate(errors_total{code=~"5..", path="/{id}"}[5m] offset 1m)) / on (job) group_left (team) up'),
    ['errors_total', 'up']);
  assert.deepEqual(metricNamesOf('label_replace(kube_pod_owner{owner_kind="ReplicaSet"}, "replicaset", "$1", "owner_name", "(.*)")'), ['kube_pod_owner']);
  assert.deepEqual(metricNamesOf('topk by (a) (1, x) * 1e3 + Inf or y bool > 0x1f and job:requests:rate5m unless z group_left w'),
    ['x', 'y', 'job:requests:rate5m', 'z', 'w']);
  assert.deepEqual(metricNamesOf('count_values("v", q) @ start() + histogram_quantile(0.9, h_bucket[5m:1m])'), ['q', 'h_bucket']);
  assert.deepEqual(metricNamesOf('vector(1)'), []);
});

test('the labels URL asks for the series of the metrics named, from start to end in whole seconds', () => {
  const url = new URL(labelsUrl('https://prom.example.com/api/prom', ['a_total', 'b'], NOW - 3600.5, NOW + 0.9));
  assert.equal(url.origin + url.pathname, 'https://prom.example.com/api/prom/api/v1/labels');
  assert.deepEqual(url.searchParams.getAll('match[]'), ['a_total', 'b']);
  assert.deepEqual([url.searchParams.get('start'), url.searchParams.get('end')], [String(NOW - 3601), String(NOW)]);
  assert.equal(new URL(labelsUrl('https://p.example.com', [], 0, 1)).searchParams.has('match[]'), false); // every series
});

test("a labels answer gives the names a query can group by, sorted, without Prometheus's own", () => {
  const answer = { status: 'success', data: ['service', '__name__', 'job', 'k8s.pod.name', 'instance', 'job', '__meta_x'] };
  assert.deepEqual(labelNamesOf(answer), ['instance', 'job', 'service']);
  assert.equal(labelNamesOf({ status: 'success', data: Array.from({ length: 300 }, (_, i) => `l${1000 + i}`) }).length, 200);
  for (const bad of [{ status: 'error', errorType: 'bad_data', error: 'invalid parameter "start"' }, { status: 'success', data: 'job' }, null]) {
    assert.throws(() => labelNamesOf(bad), /expected a successful labels answer/);
  }
});

test("the store is asked for the labels on the series its four queries read, over the last hour", async () => {
  const asked = [];
  const get = async (url) => {
    asked.push(url);
    return { status: 'success', data: ['__name__', 'http_response_status_code', 'instance', 'job'] };
  };
  const labels = await storeLabels('https://prom.example.com', TEMPLATE.queries, NOW, get);
  assert.deepEqual(labels, ['http_response_status_code', 'instance', 'job']);
  assert.equal(asked.length, 1);
  const url = new URL(asked[0]);
  assert.deepEqual(url.searchParams.getAll('match[]'), ['http_server_request_duration_seconds_count', 'http_server_request_duration_seconds_sum',
    'process_cpu_seconds_total', 'process_resident_memory_bytes']);
  assert.deepEqual([url.searchParams.get('start'), url.searchParams.get('end')], [String(NOW - 3600), String(NOW)]);
});

test('a store that cannot list its labels gives none, and says why in the log, so the admin types the label', async (t) => {
  const logged = t.mock.method(console, 'log', () => {});
  const refused = async () => ({ status: 'error', errorType: 'bad_data', error: 'unknown endpoint' });
  assert.deepEqual(await storeLabels('https://prom.example.com', TEMPLATE.queries, NOW, refused), []);
  assert.match(logged.mock.calls[0].arguments[1], /expected a successful labels answer/);
  const down = async () => { throw new Error('Your monitoring store answered 404.'); };
  assert.deepEqual(await storeLabels('https://prom.example.com', TEMPLATE.queries, NOW, down), []);
  const thrown = async () => { throw 'a bare string'; };
  assert.deepEqual(await storeLabels('https://prom.example.com', TEMPLATE.queries, NOW, thrown), []);
});
