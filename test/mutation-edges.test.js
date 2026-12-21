// The edges mutation testing (npm run mutation) found no test at: a reading exactly on a threshold, the wording of
// each why-not reason, a service gone from the later reading, a confidence or evidence sent as text, and what is
// logged when a store's alerts or the app's storage cannot be read. One example each, exact.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blastRadius, spread, stillAbnormal, updateFlags, whyNot } from '../src/engine/checks.js';
import { readDoc, WINDOW_TICKS } from '../src/engine/incident.js';
import { buildVerdict } from '../src/engine/tools.js';
import { checkResolve, cleanReason, gateRefusedKey, signoffKey } from '../src/gate.js';
import { onsetOf } from '../src/onset.js';

const HEALTHY = { latency_ms: 50, error_rate: 0.02, cpu_pct: 20, memory_mb: 300 }; // their deviations: 2, 0.01, 1.5, 6
const LOUD = { latency_ms: 150, error_rate: 0.6, cpu_pct: 80, memory_mb: 900 };
const FAULT_TICK = 60;
/** A service's readings: healthy, and from the fault tick at `faulty` for the metrics it names. */
const readings = (faulty = {}) => Object.fromEntries(Object.entries(HEALTHY).map(([m, level]) => [m,
  Array.from({ length: WINDOW_TICKS }, (_, t) => (t >= FAULT_TICK && m in faulty ? faulty[m] : level))]));
const loud = (...metrics) => readings(Object.fromEntries(metrics.map((m) => [m, LOUD[m]])));
const incident = (calls, series) => readDoc({ format: 'sherlog-incident/1', tick_seconds: 5, calls, series, logs: [] });

test('a reading exactly 3 deviations up counts as abnormal, with no alarm too: the window is then the last 5 ticks', () => {
  const inc = incident({ web: ['db'], db: [] }, { web: readings({ latency_ms: 56 }), db: readings() }); // (56 - 50) / 2 = 3
  assert.equal(inc.alarm, null); // an alarm needs 4
  assert.deepEqual(blastRadius(inc, 'web'), { service: 'web', abnormal: ['web'], explained: ['web'], unexplained: [], better: null });
  assert.deepEqual(whyNot(inc, 'db', [{ service: 'web', verified: true }]), { web: 'it calls db, so its latency_ms can come from db' });
  const under = incident({ web: ['db'], db: [] }, { web: readings({ latency_ms: 55.9 }), db: readings() });
  assert.deepEqual(blastRadius(under, 'web').abnormal, []);
  assert.deepEqual(whyNot(under, 'db', [{ service: 'web', verified: true }]), { web: 'nothing about it is abnormal right now' });
  // and after a rollback: a last minute exactly 3 deviations up is not cleared
  assert.deepEqual(stillAbnormal(inc, inc), ['web latency_ms']);
  assert.deepEqual(stillAbnormal(inc, under), []);
});

test('a service abnormal only for the last three ticks the agent saw is abnormal: the window runs to now, inclusive', () => {
  const late = Object.fromEntries(Object.entries(HEALTHY).map(([m, level]) => [m,
    Array.from({ length: WINDOW_TICKS }, (_, t) => (m === 'cpu_pct' && t >= FAULT_TICK + 4 ? LOUD[m] : level))]));
  const inc = incident({ web: [], batch: [] }, { web: loud('latency_ms'), batch: late });
  assert.deepEqual([inc.alarm, inc.now], [FAULT_TICK + 2, FAULT_TICK + 6]); // batch is loud at ticks 64, 65 and 66
  assert.deepEqual(blastRadius(inc, 'web').abnormal, ['web', 'batch']); // by how far each moved over the window
});

test('each why-not reason, word for word: the chain of calls, every metric that moved, and how much each explains', () => {
  // api -> web -> cart -> db, and three services on their own
  const calls = { api: ['web'], web: ['cart'], cart: ['db'], db: [], batch: [], idle: [], auth: [] };
  const inc = incident(calls, {
    api: loud('latency_ms', 'error_rate'), web: loud('latency_ms', 'cpu_pct'), cart: loud('latency_ms'), db: loud('latency_ms'),
    batch: loud('cpu_pct', 'memory_mb'), idle: readings(), auth: readings(),
  });
  const suspects = [
    { service: 'api', verified: true }, { service: 'web', verified: true }, { service: 'cart', verified: true }, { service: 'batch', verified: true },
    { service: 'idle', verified: false, verify_note: 'none of c2 shows idle abnormal' }, { service: 'auth', verified: false },
  ];
  assert.deepEqual(whyNot(inc, 'db', suspects), {
    api: 'it calls db (through web, cart), so its latency_ms, error_rate can come from db',
    web: 'it explains 2 of the 5 abnormal services; db explains 4', // its CPU moved too, so it is not only a victim
    cart: 'it calls db, so its latency_ms can come from db',
    batch: 'only its cpu_pct and memory_mb moved, which slows no caller down',
    idle: 'its citations failed the check: none of c2 shows idle abnormal',
    auth: 'its citations failed the check',
  });
  assert.deepEqual(whyNot(inc, 'web', [{ service: 'db', verified: true }]), {
    db: 'none found: it explains more of the outage than web (4 vs 2 abnormal services), a reason to doubt the answer',
  });
});

test('a service gone from the later reading is reported as no data, never cleared and never a crash', () => {
  const before = incident({ web: ['db'], db: [] }, { web: loud('latency_ms'), db: readings() });
  const after = incident({ web: ['cache'], cache: [] }, { web: readings(), cache: readings() });
  assert.deepEqual(stillAbnormal(before, after), ['db latency_ms (no data now)', 'db error_rate (no data now)', 'db cpu_pct (no data now)', 'db memory_mb (no data now)']);
});

test('a customer update naming two internal services lists both, and a name is matched as written, never as a pattern', () => {
  assert.deepEqual(updateFlags('auth-svc and db2 are being restarted', ['auth-svc', 'db2', 'cart']), ['mentions auth-svc, db2, also an internal service name']);
  assert.deepEqual(updateFlags('the db.v2 pool is full', ['db.v2']), ['mentions db.v2, also an internal service name']);
  assert.deepEqual(updateFlags('the dbXv2 pool is full', ['db.v2']), []);
});

test('a long customer update is read in time growing with its length, not its square, and an address at its end is found', () => {
  const started = performance.now();
  assert.deepEqual(updateFlags(`${'a'.repeat(100_000)} ${'b.'.repeat(50_000)} cart`, ['cart']), []);
  assert.deepEqual(updateFlags(`${'c'.repeat(100_000)}@shop.example`, []), ['contains an email address']);
  assert.ok(performance.now() - started < 1000, 'took 20 s before the address pattern was anchored');
});

test("a confidence sent as text is read as Python's float() reads it, and anything else counts as none", () => {
  const read = (confidence) => buildVerdict({ causes: [{ service: 'db', confidence, evidence: [] }] }, {}).causes[0].confidence;
  const cases = [[' .5 ', 0.5], ['.25', 0.25], ['1e-1', 0.1], ['1e-10', 1e-10], ['5E-1', 0.5], ['1e2', 1], ['12.5', 1], ['+0.25', 0.25], ['1.', 1],
    ['-3', 0], ['0.9 sure', 0], ['0.9abc', 0], ['abc0.9', 0], ['.', 0], ['e5', 0], ['1e', 0], ['1e+-2', 0], ['', 0], ['high', 0],
    [true, 1], [false, 0], [null, 0], [[0.9], 0], [{}, 0]];
  for (const [sent, expected] of cases) assert.equal(read(sent), expected, JSON.stringify(sent));
  assert.ok(Object.is(read(-0), 0), 'minus zero is zero');
  const verdict = buildVerdict({ causes: [{ service: 'db', confidence: -0, evidence: ['c0'] }] }, { c0: { shows: ['db'] } });
  assert.equal(verdict.escalation, 'confidence 0% is below 80%');
});

test("evidence sent as one string, not a list, is read letter by letter as Python's list() reads it, so it cites nothing made", () => {
  const [cause] = buildVerdict({ causes: [{ service: 'db', confidence: 0.9, evidence: 'c0' }] }, { c0: { shows: ['db'] } }).causes;
  assert.deepEqual([cause.evidence, cause.verified, cause.verify_note], [['c', '0'], false, 'cited call(s) c, 0 were never made']);
});

test('a sign-off reason of exactly 10 characters is enough, and 9 are not', () => {
  assert.equal(cleanReason(' rolled it. '), 'rolled it.');
  assert.equal(cleanReason(' rolled it '), null);
});

test("the gate's two notes are kept under the names a site's storage already holds", () => {
  assert.deepEqual([signoffKey('INC-7'), gateRefusedKey('INC-7')], ['signoff:INC-7', 'gate-refused:INC-7']);
});

test('a storage failure at the resolve gate is logged with the error itself', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const failure = new Error('storage unavailable');
  assert.deepEqual(await checkResolve(async () => { throw failure; }, async () => null), { result: true });
  assert.deepEqual(logged.mock.calls[0].arguments, ['sherlog resolve gate let the transition through after an error', failure]);
});

test("a store whose alerts cannot be read is logged with the reason, and only a success is taken as an answer", async (t) => {
  const log = t.mock.method(console, 'log', () => {});
  const created = Date.parse('2026-12-05T14:10:00Z') / 1000;
  const firing = [{ state: 'firing', labels: { alertname: 'Slow' }, activeAt: '2026-12-05T14:02:00Z' }];
  const answers = [async () => null, async () => ({ status: 'success' }), async () => ({ status: 'error', data: { alerts: firing } }),
    async () => { throw new Error('Your monitoring store answered 404.'); }, async () => { throw 'refused'; }];
  for (const get of answers) {
    assert.deepEqual(await onsetOf('https://prom.example.com', created, get), { source: 'created', at: created, guard: 0, why: 'unreadable' });
  }
  const said = 'sherlog alerts not read, so the start is the creation time';
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [[said, 'not a /api/v1/alerts answer'], [said, 'not a /api/v1/alerts answer'],
    [said, 'not a /api/v1/alerts answer'], [said, 'Your monitoring store answered 404.'], [said, 'refused']]);
});

// --- how the outage spread, for the picture under the verdict ------------------------------------------------------

/** Every service slowed but those named healthy, and the spread from `service` over what it explains. */
const spreadFrom = (calls, service, healthy = []) => {
  const inc = incident(calls, Object.fromEntries(Object.keys(calls).map((s) => [s, healthy.includes(s) ? readings() : loud('latency_ms')])));
  return spread(inc, service, blastRadius(inc, service).explained);
};

test('each caller is given with the service it calls that leads to the cause, nearest first', () => {
  // front moved as far as the rest and is listed first in the graph: only the hops put it last
  assert.deepEqual(spreadFrom({ front: ['checkout'], checkout: ['cart'], cart: ['cache'], cache: [] }, 'cache'), [
    { service: 'cart', via: 'cache', hops: 1 }, { service: 'checkout', via: 'cart', hops: 2 }, { service: 'front', via: 'checkout', hops: 3 },
  ]);
});

test('the shortest way to the cause counts when a service has two', () => {
  const web = spreadFrom({ web: ['cart', 'cache'], cart: ['cache'], cache: [] }, 'cache').find((s) => s.service === 'web');
  assert.deepEqual(web, { service: 'web', via: 'cache', hops: 1 });
});

test('a service the cause does not explain, a healthy caller and the cause itself are left out of the spread', () => {
  assert.deepEqual(spreadFrom({ web: ['cache'], cache: [], mail: [], cron: ['cache'] }, 'cache', ['cron']).map((s) => s.service), ['web']);
});
