// The demo store bundled in the app (src/demo-store.js): read through the app's own readers, it answers as the
// engine's demo store does, its outages raise an alarm and carry their truth, and its fix check clears only when the
// root is rolled back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoGet, demoTruth, verifyDemoFix } from '../src/demo-store.js';
import { readStore } from '../src/run.js';
import { blastRadius } from '../src/engine/checks.js';
import { CALLS, SERVICES, readDoc } from '../src/engine/incident.js';
import { findGraph } from '../src/callgraph.js';
import { beganAt, deployLine, deployOf, deployQuery } from '../src/deploys.js';
import { DEMO_URL } from '../src/settings.js';
import { DEMO } from './store-fakes.js';

const STORE = { url: DEMO_URL, demo: true };
const HOUR = 3600;
const FIRST_HOUR = 490272; // 2025-12-06, 00:00 UTC: this hour and the next five are one round of the outages
const MOMENTS = Array.from({ length: 6 }, (_, i) => (FIRST_HOUR + i) * HOUR + 1234.567); // a moment inside each hour
const numbers = (answer) => answer.data.result.map((r) => [r.metric, r.values.map(([t, v]) => [Number(t), Number(v)])]);
const rangeUrl = (query, start, end) => `${DEMO_URL}/api/v1/query_range?${new URLSearchParams({ query, start, end, step: '5s' })}`;
const instantUrl = (query, at) => `${DEMO_URL}/api/v1/query?${new URLSearchParams({ query, time: at })}`;

test('at the moment the engine recorded, the bundled store answers as its demo store did, number for number', async () => {
  const get = demoGet(DEMO.end);
  for (const query of Object.values(DEMO.queries)) {
    assert.deepEqual(numbers(await get(rangeUrl(query, DEMO.end - 605, DEMO.end + 5))), numbers(DEMO.answers[query]), query);
  }
  assert.deepEqual(await readStore(STORE, DEMO.end, get), DEMO.doc);
  assert.deepEqual(demoTruth(DEMO.end), { root: 'email', fault: 'errors' });
  // the engine's own answer at that moment (demoprom.instant): the ReplicaSet of days ago, and the new one
  const sets = await get(instantUrl(deployQuery('email'), DEMO.end));
  assert.deepEqual(sets.data.result.map((r) => [r.metric, Number(r.value[0]), Number(r.value[1])]), [
    [{ namespace: 'shop', replicaset: 'email-s8gb4xmrpj' }, DEMO.end, 1764738000],
    [{ namespace: 'shop', replicaset: 'email-xljqzn26qq' }, DEMO.end, 1764999590],
  ]);
});

test('each hour has an outage in progress that spread to other services, never the last hour\'s, and six hours later it repeats', async () => {
  const roots = [];
  for (const at of MOMENTS) {
    const inc = readDoc(await readStore(STORE, at, demoGet(at)));
    const { root, fault } = demoTruth(at);
    assert.notEqual(inc.alarm, null, `${root} ${fault}`);
    assert.ok(SERVICES.includes(root) && ['latency', 'errors', 'cpu', 'memory'].includes(fault));
    assert.deepEqual(demoTruth(at + 6 * HOUR), { root, fault });
    // a practice incident shows the cause told apart from what depends on it, so there must be something that does
    const { abnormal, explained } = blastRadius(inc, root);
    assert.ok(explained.length > 1, `${root}'s outage reached no other service`);
    assert.deepEqual(explained, abnormal);
    assert.notEqual(demoTruth(at + HOUR).root, root);
    roots.push(root);
  }
  assert.deepEqual(roots, ['cache', 'payment', 'cache', 'payment', 'recommend', 'email']);
});

test('rolling back the root stops every demo outage; rolling back any other service never does', async () => {
  for (const at of MOMENTS) {
    const { root } = demoTruth(at);
    assert.deepEqual(await verifyDemoFix(at, root), { cleared: true, still_abnormal: [], method: 'replay' }, root);
    for (const other of SERVICES.filter((s) => s !== root)) {
      const found = await verifyDemoFix(at, other);
      assert.equal(found.cleared, false, `${other} rolled back, ${root} broken`);
      assert.ok(found.still_abnormal.some((reading) => reading.startsWith(`${root} `)), `${found.still_abnormal}`);
    }
  }
});

test("beside the metrics, the store holds the shop's call graph and the root's deploy just before its outage began", async () => {
  for (const at of MOMENTS) {
    const { root } = demoTruth(at);
    const inc = readDoc(await readStore(STORE, at, demoGet(at)));
    const found = await findGraph(DEMO_URL, SERVICES, at, demoGet(at));
    assert.deepEqual(found, { calls: CALLS, metric: 'traces_service_graph_request_total', edges: 13, services: 11 });
    const began = beganAt(inc.alarm, at);
    const deploy = await deployOf(DEMO_URL, root, began, at, demoGet(at));
    assert.match(deployLine({ deploy, verdict: { answer: root } }),
      new RegExp(`^${root} was deployed at \\d\\d:\\d\\d UTC, 4 minutes before the outage began \\(ReplicaSet ${root}-[a-z0-9]{10}, namespace shop\\): roll back that deploy\\.$`));
    const other = SERVICES.find((s) => s !== root);
    assert.deepEqual(await deployOf(DEMO_URL, other, began, at, demoGet(at)), { service: other, began, at: null, seen: ['replicaset'] }); // days old only
  }
});

test('anything else the store is asked matches nothing, and a path it does not serve is refused', async () => {
  const at = MOMENTS[0];
  const get = demoGet(at);
  const empty = (resultType) => ({ status: 'success', data: { resultType, result: [] } });
  assert.deepEqual(await get(rangeUrl('up', at - 600, at)), empty('matrix'));
  assert.deepEqual(await get(rangeUrl('sherlog_demo_cpu_pct', at, at - 600)), empty('matrix'));
  assert.deepEqual(await get(instantUrl('up', at)), empty('vector'));
  const every = await get(instantUrl('kube_replicaset_created', at)); // names no service: each one's, and the root's new one
  assert.equal(every.data.result.length, SERVICES.length + 1);
  await assert.rejects(get(`${DEMO_URL}/api/v1/alerts`), /the demo store has no \/demo\/prometheus\/api\/v1\/alerts/);
});
