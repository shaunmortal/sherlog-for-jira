// The incident engine, one promise at a time: the healthy baseline and its floors, the alarm to the tick and to the
// decimal, the window the agent sees, which service a log line is about, and every refusal a document can meet, in
// its exact words. The inputs are small on purpose: a two-service system reporting one metric of its own, steady at
// 100, where one deviation is exactly 1 (the 1% floor), so a reading of 104 is exactly 4 deviations up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Incident, METRICS, SERVICES, about, checkCalls, readDoc, zscoreRanking } from '../src/engine/incident.js';

const steady = (level) => Array(120).fill(level);
/** `level` on every tick, except the readings given as {tick: value}. */
const readings = (level, changes) => steady(level).map((v, t) => changes[t] ?? v);
/** `before` up to tick `from`, `after` from then on. */
const step = (before, after, from) => steady(before).map((v, t) => (t < from ? v : after));

const twoServices = (over = {}) => ({
  format: 'sherlog-incident/1', tick_seconds: 5, calls: { api: ['db'], db: [] }, metrics: ['qps'],
  series: { api: { qps: steady(100) }, db: { qps: steady(100) } }, ...over,
});
/** The two services, db's qps as given. */
const withDb = (qps) => twoServices({ series: { api: { qps: steady(100) }, db: { qps } } });
/** The two services reporting qps and lag, as given per service. */
const twoMetrics = (api, db) => twoServices({ metrics: ['qps', 'lag'], series: { api, db } });

const HEALTHY = { latency_ms: 20, error_rate: 0.01, cpu_pct: 30, memory_mb: 200 };
const healthyService = () => Object.fromEntries(METRICS.map((m) => [m, steady(HEALTHY[m])]));
/** The shop's eleven services, each with its four metrics at a healthy level. */
const shop = (over = {}) => ({
  format: 'sherlog-incident/1', tick_seconds: 5, series: Object.fromEntries(SERVICES.map((s) => [s, healthyService()])), ...over,
});
/** The shop, with cache's readings of one metric as given. */
const shopWithCache = (metric, values) => {
  const doc = shop();
  return { ...doc, series: { ...doc.series, cache: { ...doc.series.cache, [metric]: values } } };
};
const line = (over = {}) => ({ tick: 61, service: 'api', level: 'ERROR', text: 'request failed', ...over });
const graphOf = (count) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`s${i}`, []]));
const refuses = (doc, message) => assert.throws(() => readDoc(doc), { message });

// --- the healthy baseline -------------------------------------------------------------------------------------

test('the baseline is the first 60 ticks: a jump at tick 60 leaves the normal level and range untouched', () => {
  const inc = readDoc(withDb(step(100, 200, 60)));

  assert.deepEqual(inc.stats.get('db|qps'), [100, 1]);
});

test('tick 59 is still part of the baseline', () => {
  const inc = readDoc(withDb(readings(100, { 59: 160 })));

  assert.equal(inc.stats.get('db|qps')[0], 101);
});

test('with no onset guard the baseline runs to tick 60, so a fault from tick 55 passes for normal and no alarm fires', () => {
  const inc = readDoc(withDb(step(100, 200, 55)));

  assert.equal(inc.baselineEnd, 60);
  assert.equal(inc.alarm, null);
});

test('an onset guard of 5 ends the baseline at tick 55, keeping a fault that began there out of normal', () => {
  const inc = readDoc(withDb(step(100, 200, 55)), 5);

  assert.equal(inc.baselineEnd, 55);
  assert.deepEqual(inc.stats.get('db|qps'), [100, 1]);
});

test('with an onset guard the alarm is still sought from tick 60, where a fault already under way fires at once', () => {
  const inc = readDoc(withDb(step(100, 200, 55)), 5);

  assert.equal(inc.alarm, 60);
});

test("a flat reading of the shop gets its metric's own floor as its normal range: 2 ms, 0.01, 1.5 points, 6 MB", () => {
  const inc = readDoc(shop());

  assert.deepEqual(METRICS.map((m) => inc.stats.get(`cache|${m}`)[1]), [2, 0.01, 1.5, 6]);
});

test("a flat reading of a document's own metric gets 1% of its level as its normal range", () => {
  const inc = readDoc(withDb(steady(250)));

  assert.equal(inc.stats.get('db|qps')[1], 2.5);
});

test('the 1% floor of a level below zero is taken from its size', () => {
  const inc = readDoc(withDb(steady(-250)));

  assert.equal(inc.stats.get('db|qps')[1], 2.5);
});

test('a reading flat at zero still gets a tiny normal range, so its z-score is defined', () => {
  const inc = readDoc(withDb(steady(0)));

  assert.equal(inc.stats.get('db|qps')[1], 1e-6);
});

test('a reading noisier than its floor keeps its own deviation as its normal range', () => {
  const noisy = steady(100).map((v, t) => (t % 2 ? 110 : 90));

  const inc = readDoc(withDb(noisy));

  assert.deepEqual(inc.stats.get('db|qps'), [100, 10]);
});

test("one of the shop's four metric names keeps its fixed floor in a document with its own metrics", () => {
  const inc = readDoc(twoServices({ metrics: ['latency_ms'], series: { api: { latency_ms: steady(500) }, db: { latency_ms: steady(500) } } }));

  assert.equal(inc.stats.get('db|latency_ms')[1], 2);
});

test('a z-score is how many normal ranges a reading sits above its normal level', () => {
  const inc = readDoc(withDb(readings(100, { 80: 104 })));

  assert.equal(inc.z('db', 'qps', 80), 4);
});

test('a reading below its normal level has a negative z-score', () => {
  const inc = readDoc(withDb(readings(100, { 80: 97 })));

  assert.equal(inc.z('db', 'qps', 80), -3);
});

// --- the alarm ------------------------------------------------------------------------------------------------

test('three ticks in a row at exactly 4 deviations raise the alarm on the third', () => {
  const inc = readDoc(withDb(readings(100, { 70: 104, 71: 104, 72: 104 })));

  assert.equal(inc.alarm, 72);
});

test('two ticks in a row are not enough for an alarm', () => {
  const inc = readDoc(withDb(readings(100, { 70: 104, 71: 104 })));

  assert.equal(inc.alarm, null);
});

test('a reading a hair under 4 deviations never raises the alarm, however long it lasts', () => {
  const inc = readDoc(withDb(step(100, 103.99, 60)));

  assert.equal(inc.alarm, null);
});

test('a fault that starts on tick 60 raises the alarm at tick 62', () => {
  const inc = readDoc(withDb(step(100, 104, 60)));

  assert.equal(inc.alarm, 62);
});

test('three abnormal ticks that end before tick 60 raise nothing: the alarm is not sought before the stated start', () => {
  const inc = readDoc(withDb(readings(100, { 57: 1000, 58: 1000, 59: 1000 })));

  assert.ok(inc.z('db', 'qps', 57) >= 4);
  assert.equal(inc.alarm, null);
});

test('the last three ticks of the window can still raise the alarm, on tick 119', () => {
  const inc = readDoc(withDb(readings(100, { 117: 104, 118: 104, 119: 104 })));

  assert.equal(inc.alarm, 119);
});

test('a service that does not report a watched metric is simply not watched for it', () => {
  const inc = readDoc(twoMetrics({ qps: steady(100) }, { qps: steady(100), lag: step(100, 104, 60) }));

  assert.equal(inc.alarm, 62);
});

test('alarmOn watches only the metrics it is given', () => {
  const inc = readDoc(twoMetrics({ qps: steady(100) }, { qps: steady(100), lag: step(100, 104, 60) }));

  assert.deepEqual([inc.alarmOn(['qps']), inc.alarmOn(['lag'])], [null, 62]);
});

test('with no alarm, now is the last tick of the window', () => {
  const inc = readDoc(twoServices());

  assert.deepEqual([inc.alarm, inc.now], [null, 119]);
});

test('now is four ticks after the alarm', () => {
  const inc = readDoc(withDb(step(100, 104, 60)));

  assert.equal(inc.now, 66);
});

test('now never runs past the last tick, even when the alarm fires three ticks from the end', () => {
  const inc = readDoc(withDb(readings(100, { 114: 104, 115: 104, 116: 104 })));

  assert.deepEqual([inc.alarm, inc.now], [116, 119]);
});

// --- the window, the worst metric, the ranking ----------------------------------------------------------------

test('the window z-score is the mean z from the alarm to now, and nothing before or after', () => {
  const inc = readDoc(withDb(readings(100, { 60: 104, 61: 104, 62: 104, 63: 110, 64: 110, 65: 110, 66: 110, 67: 1000 })));

  assert.equal(inc.windowZ('db', 'qps'), 8.8);
});

test('with no alarm, the window is the last five ticks', () => {
  const inc = readDoc(withDb(readings(100, { 114: 103.5, 115: 101, 116: 102, 117: 103, 118: 102, 119: 101 })));

  assert.equal(inc.windowZ('db', 'qps'), 1.8);
});

test("worst names a service's most abnormal metric and its window z-score", () => {
  const inc = readDoc(twoMetrics({ qps: steady(100) }, { qps: step(100, 104, 60), lag: step(100, 108, 60) }));

  assert.deepEqual(inc.worst('db'), ['lag', 8]);
});

test('of two equally abnormal metrics, worst names the one the document lists first', () => {
  const inc = readDoc(twoMetrics({ qps: steady(100) }, { qps: step(100, 104, 60), lag: step(100, 104, 60) }));

  assert.deepEqual(inc.worst('db'), ['qps', 4]);
});

test('the z-score ranking puts the most abnormal service first', () => {
  const inc = readDoc(twoServices({
    calls: { api: ['db', 'cache'], db: [], cache: [] },
    series: { api: { qps: steady(100) }, db: { qps: step(100, 104, 60) }, cache: { qps: step(100, 108, 60) } },
  }));

  assert.deepEqual(zscoreRanking(inc), ['cache', 'db', 'api']);
});

test('services that are equally abnormal keep the order of the call graph in the ranking', () => {
  const inc = readDoc(twoServices({
    calls: { api: ['db', 'cache'], db: [], cache: [] },
    series: { api: { qps: steady(100) }, db: { qps: steady(100) }, cache: { qps: steady(100) } },
  }));

  assert.deepEqual(zscoreRanking(inc), ['api', 'db', 'cache']);
});

// --- what an incident knows of its system ---------------------------------------------------------------------

test('a document with no call graph is read as the shop: its eleven services, frontend first', () => {
  const inc = readDoc(shop());

  assert.equal(inc.calls, null);
  assert.deepEqual(inc.services, ['frontend', 'recommend', 'checkout', 'shipping', 'catalog', 'cart', 'payment', 'email', 'currency', 'db', 'cache']);
});

test("the shop's call graph is the one the engine of record simulates, call for call", () => {
  const inc = readDoc(shop());

  assert.deepEqual(inc.callees, {
    frontend: ['catalog', 'recommend', 'cart', 'checkout'], recommend: ['catalog'],
    checkout: ['cart', 'payment', 'shipping', 'currency', 'email'], shipping: ['currency'], catalog: ['db'],
    cart: ['cache'], payment: [], email: [], currency: [], db: [], cache: [],
  });
});

test("the shop's callers are read off its calls: catalog is called by frontend and recommend, frontend by nobody", () => {
  const inc = readDoc(shop());

  assert.deepEqual([inc.callers.catalog, inc.callers.frontend], [['frontend', 'recommend'], []]);
});

test("a document's own call graph gives its services, who each calls and who calls each", () => {
  const calls = { api: ['db', 'cache'], db: ['cache'], cache: [] };

  const inc = readDoc(twoServices({ calls, series: { api: { qps: steady(100) }, db: { qps: steady(100) }, cache: { qps: steady(100) } } }));

  assert.deepEqual(inc.services, ['api', 'db', 'cache']);
  assert.deepEqual(inc.callees, calls);
  assert.deepEqual(inc.callers, { api: [], db: ['api'], cache: ['api', 'db'] });
});

test('each service is measured on the metrics it reports, in the order the document lists them', () => {
  const inc = readDoc(twoMetrics({ lag: steady(5), qps: steady(100) }, { lag: steady(5) }));

  assert.deepEqual(inc.measured, { api: ['qps', 'lag'], db: ['lag'] });
});

test("a shop document is measured on the shop's four metrics", () => {
  const inc = readDoc(shop());

  assert.deepEqual(inc.metrics, ['latency_ms', 'error_rate', 'cpu_pct', 'memory_mb']);
});

test('the truth of an upload is unknown: it has no root, and is not taken for self-measured', () => {
  const inc = readDoc(twoServices());

  assert.deepEqual([inc.root, inc.selfMeasured], [null, false]);
});

test('an Incident built from series alone is the shop, on its four metrics, with no logs', () => {
  const inc = new Incident({ series: shop().series });

  assert.deepEqual([inc.services, inc.metrics, inc.logs], [SERVICES, METRICS, []]);
});

// --- which service a log line is about ------------------------------------------------------------------------

const NAMES = { cart: 'cart', cache: 'cache', db: 'db', Get: 'cache' };

test('a line naming another service is about that service', () => {
  assert.equal(about('cart', 'timeout calling cache', NAMES), 'cache');
});

test("a line naming another service's RPC is about the service that owns the RPC", () => {
  assert.equal(about('cart', 'rpc Get failed', NAMES), 'cache');
});

test('a line naming nobody is about the service that wrote it', () => {
  assert.equal(about('cart', 'out of memory', NAMES), 'cart');
});

test("the writer's own name is passed over for the next service the line names", () => {
  assert.equal(about('cart', 'cart cannot reach db', NAMES), 'db');
});

test('of two other services named, the first in the line is the one it is about', () => {
  assert.equal(about('cart', 'db is fine but cache is not', NAMES), 'db');
});

test('a name that only starts a longer word is not a mention', () => {
  assert.equal(about('db', 'cartoon loaded', NAMES), 'db');
});

test('a name that only ends a longer word is not a mention', () => {
  assert.equal(about('db', 'minicart loaded', NAMES), 'db');
});

test('a digit or an underscore joins a name into a longer word too', () => {
  assert.equal(about('db', 'cart_2 and cart2 loaded', NAMES), 'db');
});

test('an accented letter joins a name into a longer word too', () => {
  assert.equal(about('db', 'cartão recusado', NAMES), 'db');
});

test('a dash does not: cart-service names cart', () => {
  assert.equal(about('db', 'cart-service is down', NAMES), 'cart');
});

test('names are case-sensitive: "get" is just a word where the RPC is Get', () => {
  assert.equal(about('cart', 'could not get the item', NAMES), 'cart');
});

test('where one name starts another, the longer one is meant: api-gateway, not api', () => {
  assert.equal(about('db', 'api-gateway refused the call', { api: 'api', 'api-gateway': 'api-gateway', db: 'db' }), 'api-gateway');
});

test('a name is looked for as written, never as a pattern', () => {
  assert.equal(about('db', 'node a.b is down', { 'a.b': 'node-ab', db: 'db' }), 'node-ab');
});

// --- readDoc: the envelope ------------------------------------------------------------------------------------

test('null is refused: the telemetry must be a JSON object', () => {
  refuses(null, 'the telemetry must be a JSON object');
});

test('a list is refused as not a JSON object', () => {
  refuses([twoServices()], 'the telemetry must be a JSON object');
});

test('text is refused as not a JSON object', () => {
  refuses('sherlog-incident/1', 'the telemetry must be a JSON object');
});

test('a field the format does not have is refused by name', () => {
  refuses(twoServices({ onset: 60 }), 'unexpected field "onset"');
});

test('a refused name of 40 characters is quoted whole', () => {
  refuses(twoServices({ ['x'.repeat(40)]: 1 }), `unexpected field "${'x'.repeat(40)}"`);
});

test('a refused name of 41 characters is quoted cut to 40, so a huge one is never echoed back whole', () => {
  refuses(twoServices({ ['x'.repeat(41)]: 1 }), `unexpected field "${'x'.repeat(40)}"…`);
});

test('any other format is refused', () => {
  refuses(twoServices({ format: 'sherlog-incident/2' }), 'format must be "sherlog-incident/1"');
});

test('any other tick length is refused', () => {
  refuses(twoServices({ tick_seconds: 10 }), 'tick_seconds must be 5');
});

test('the tick length as text is refused: nothing is coerced', () => {
  refuses(twoServices({ tick_seconds: '5' }), 'tick_seconds must be 5');
});

test('calls, rpc and metrics given as null count as left out', () => {
  const inc = readDoc(shop({ calls: null, rpc: null, metrics: null }));

  assert.deepEqual([inc.calls, inc.metrics], [null, METRICS]);
});

// --- readDoc: the call graph ----------------------------------------------------------------------------------

test('calls given as a list is refused', () => {
  refuses(twoServices({ calls: ['api', 'db'] }), 'calls must map each service to the list of services it calls');
});

test('a call graph of one service is refused', () => {
  assert.throws(() => checkCalls({ api: [] }), { message: 'calls must name 2 to 80 services' });
});

test('a call graph of 80 services is accepted', () => {
  assert.doesNotThrow(() => checkCalls(graphOf(80)));
});

test('a call graph of 81 services is refused', () => {
  assert.throws(() => checkCalls(graphOf(81)), { message: 'calls must name 2 to 80 services' });
});

test('a service name may be a single letter', () => {
  assert.doesNotThrow(() => checkCalls({ a: ['b'], b: [] }));
});

test('a service name may hold digits and dashes after its first letter', () => {
  assert.doesNotThrow(() => checkCalls({ 'api-v2': ['db-1'], 'db-1': [] }));
});

test('a service name must start with a letter', () => {
  assert.throws(() => checkCalls({ '2api': [], db: [] }), { message: '"2api" is not a valid service name' });
});

test('a service name must not end with a dash', () => {
  assert.throws(() => checkCalls({ 'api-': [], db: [] }), { message: '"api-" is not a valid service name' });
});

test('a service name must be lowercase', () => {
  assert.throws(() => checkCalls({ Api: [], db: [] }), { message: '"Api" is not a valid service name' });
});

test('a service name may not hold an underscore', () => {
  assert.throws(() => checkCalls({ api_v2: [], db: [] }), { message: '"api_v2" is not a valid service name' });
});

test('a service name of 40 characters is accepted', () => {
  assert.doesNotThrow(() => checkCalls({ ['a'.repeat(40)]: [], db: [] }));
});

test('a service name of 41 characters is refused', () => {
  assert.throws(() => checkCalls({ ['a'.repeat(41)]: [], db: [] }), { message: `"${'a'.repeat(40)}"… is not a valid service name` });
});

test("a service's callees given as text are refused", () => {
  refuses(twoServices({ calls: { api: 'db', db: [] } }), 'calls.api must be a list of services');
});

test('a callee with a name no service could have is refused as a name', () => {
  refuses(twoServices({ calls: { api: ['DB'], db: [] } }), '"DB" is not a valid service name');
});

test('a callee that is not text is refused as a name', () => {
  refuses(twoServices({ calls: { api: [7], db: [] } }), '7 is not a valid service name');
});

test('a callee given as a list holding a name is not a name', () => {
  refuses(twoServices({ calls: { api: [['db']], db: [] } }), '["db"] is not a valid service name');
});

test('a service that calls itself is refused', () => {
  refuses(twoServices({ calls: { api: ['api'], db: [] } }), 'api calls itself');
});

test('a callee that is not one of the services is refused, with what to add', () => {
  refuses(twoServices({ calls: { api: ['cache'], db: [] } }),
    'api calls cache, which is not one of the services in calls; add it, with the services it calls (or [])');
});

test('a callee listed twice is refused', () => {
  refuses(twoServices({ calls: { api: ['db', 'db'], db: [] } }), 'api lists db twice');
});

test('a callee named constructor that is not a service is refused like any unknown callee',
  { todo: "checkCalls looks callees up with `in`, which also finds what every object inherits, so 'constructor' passes as a known service" }, () => {
    assert.throws(() => checkCalls({ api: ['constructor'], db: [] }),
      { message: 'api calls constructor, which is not one of the services in calls; add it, with the services it calls (or [])' });
  });

// --- readDoc: RPC names ---------------------------------------------------------------------------------------

test("rpc without calls is refused: the shop's RPC names are fixed", () => {
  refuses(shop({ rpc: { cache: 'Fetch' } }), "rpc needs calls: without them the services are the shop's, whose RPC names are fixed");
});

test('rpc given as a list is refused', () => {
  refuses(twoServices({ rpc: ['Query'] }), 'rpc must map services to their RPC names');
});

test('an RPC for a service that is not in calls is refused', () => {
  refuses(twoServices({ rpc: { cache: 'Get' } }), 'cache is not one of the services in calls');
});

test('an RPC name may hold capitals, digits and underscores', () => {
  assert.doesNotThrow(() => readDoc(twoServices({ rpc: { db: 'Run_Query2' } })));
});

test('an RPC name must start with a letter', () => {
  refuses(twoServices({ rpc: { db: '9Query' } }), '"9Query" is not a valid RPC name');
});

test('an RPC name may not hold a dash', () => {
  refuses(twoServices({ rpc: { db: 'Run-Query' } }), '"Run-Query" is not a valid RPC name');
});

test('an RPC name that is not text is refused', () => {
  refuses(twoServices({ rpc: { db: 5 } }), '5 is not a valid RPC name');
});

test('an RPC name of 40 characters is accepted', () => {
  assert.doesNotThrow(() => readDoc(twoServices({ rpc: { db: 'Q'.repeat(40) } })));
});

test('an RPC name of 41 characters is refused', () => {
  refuses(twoServices({ rpc: { db: 'Q'.repeat(41) } }), `"${'Q'.repeat(40)}"… is not a valid RPC name`);
});

test('an RPC named like a service is refused: one word cannot name both', () => {
  refuses(twoServices({ rpc: { api: 'db' } }), 'db names both db and api; give each its own name');
});

test('two services with the same RPC name are refused', () => {
  refuses(twoServices({ rpc: { api: 'Query', db: 'Query' } }), 'Query names both api and db; give each its own name');
});

test('an RPC named toString is accepted like any other name',
  { todo: "readDoc checks an RPC name with `in`, which also finds what every object inherits, so toString is refused as already naming a service" }, () => {
    assert.doesNotThrow(() => readDoc(twoServices({ rpc: { db: 'toString' } })));
  });

test('an RPC for a service named constructor, which is not in calls, is refused',
  { todo: "readDoc looks the service up with `in`, which also finds what every object inherits, so 'constructor' passes as a service in calls" }, () => {
    refuses(twoServices({ rpc: { constructor: 'Build' } }), 'constructor is not one of the services in calls');
  });

// --- readDoc: its own metrics ---------------------------------------------------------------------------------

test('metrics given as text are refused', () => {
  refuses(twoServices({ metrics: 'qps' }), 'metrics must list 1 to 10 names');
});

test('an empty list of metrics is refused', () => {
  refuses(twoServices({ metrics: [] }), 'metrics must list 1 to 10 names');
});

test('ten metric names are accepted', () => {
  assert.doesNotThrow(() => readDoc(twoServices({ metrics: ['qps', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10'] })));
});

test('eleven metric names are refused', () => {
  refuses(twoServices({ metrics: ['qps', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm11'] }), 'metrics must list 1 to 10 names');
});

test('a metric name may hold digits and underscores after its first letter', () => {
  assert.doesNotThrow(() => readDoc(twoServices({ metrics: ['qps', 'p99_ms'] })));
});

test('a metric name must be lowercase', () => {
  refuses(twoServices({ metrics: ['Qps'] }), '"Qps" is not a valid metric name');
});

test('a metric name must start with a letter', () => {
  refuses(twoServices({ metrics: ['9p'] }), '"9p" is not a valid metric name');
});

test('a metric name may not hold a dash', () => {
  refuses(twoServices({ metrics: ['p-99'] }), '"p-99" is not a valid metric name');
});

test('a metric name of 40 characters is accepted', () => {
  assert.doesNotThrow(() => readDoc(twoServices({ metrics: ['qps', 'm'.repeat(40)] })));
});

test('a metric name of 41 characters is refused', () => {
  refuses(twoServices({ metrics: ['qps', 'm'.repeat(41)] }), `"${'m'.repeat(40)}"… is not a valid metric name`);
});

test('a metric listed twice is refused', () => {
  refuses(twoServices({ metrics: ['qps', 'lag', 'qps'] }), 'qps is listed twice');
});

test('a metric named constructor is read like any other metric',
  { todo: "checkTicks looks a metric's limits up with `in`, which also finds what every object inherits, so a metric named constructor crashes with a TypeError instead of being read" }, () => {
    const inc = readDoc(twoServices({ metrics: ['constructor'], series: { api: { constructor: steady(100) }, db: { constructor: steady(100) } } }));

    assert.deepEqual(inc.stats.get('db|constructor'), [100, 1]);
  });

test('a listed metric named constructor that no service reports is simply not measured',
  { todo: "the Incident finds what a service reports with `in`, which also finds what every object inherits, so every service seems to report 'constructor' and the baseline crashes with a TypeError" }, () => {
    const inc = readDoc(twoServices({ metrics: ['qps', 'constructor'] }));

    assert.deepEqual(inc.measured, { api: ['qps'], db: ['qps'] });
  });

// --- readDoc: the series --------------------------------------------------------------------------------------

test('series given as a list is refused', () => {
  refuses(twoServices({ series: [] }), 'series must map each service to its readings');
});

test('a service of the call graph with no readings is refused by name', () => {
  refuses(twoServices({ series: { api: { qps: steady(100) } } }), 'series has no readings for db');
});

test('readings for a service outside the call graph are refused', () => {
  refuses(twoServices({ series: { api: { qps: steady(100) }, db: { qps: steady(100) }, cache: { qps: steady(100) } } }),
    '"cache" is not one of the services in calls');
});

test("with no call graph, readings for a service that is not the shop's are refused, with the way out", () => {
  refuses(shop({ series: { ...shop().series, api: healthyService() } }),
    '"api" is not one of the shop\'s services; send your own call graph in calls');
});

test("a service's readings given as a bare list are refused", () => {
  refuses(twoServices({ series: { api: steady(100), db: { qps: steady(100) } } }), 'series.api must map metrics to readings');
});

test("a reading under a name the document's metrics do not list is refused, with the names that are", () => {
  refuses(twoMetrics({ qps: steady(100), rps: steady(100) }, { qps: steady(100) }), 'series.api has "rps", which is not one of qps, lag');
});

test("with no metrics of its own, a reading outside the shop's four is refused", () => {
  refuses(shopWithCache('qps', steady(100)), 'series.cache has "qps", which is not one of latency_ms, error_rate, cpu_pct, memory_mb');
});

test("with no metrics of its own, a service must report all four: the first one missing is named", () => {
  const doc = shop();
  const { cpu_pct: _dropped, ...rest } = doc.series.cache;

  refuses({ ...doc, series: { ...doc.series, cache: rest } }, 'series.cache has no cpu_pct');
});

test('under its own metrics, a service that reports none of them is refused', () => {
  refuses(twoServices({ series: { api: {}, db: { qps: steady(100) } } }), 'series.api reports none of the metrics in metrics; give it at least one');
});

test('119 readings are refused: a series holds exactly 120', () => {
  refuses(withDb(steady(100).slice(1)), 'series.db.qps must hold exactly 120 readings');
});

test('121 readings are refused', () => {
  refuses(withDb([...steady(100), 100]), 'series.db.qps must hold exactly 120 readings');
});

test('text of 120 characters is not 120 readings', () => {
  refuses(withDb('1'.repeat(120)), 'series.db.qps must hold exactly 120 readings');
});

test('a reading given as text is refused, with its tick', () => {
  refuses(withDb(readings(100, { 3: '100' })), 'series.db.qps tick 3 is not a finite number');
});

test('a missing reading on the very first tick is refused', () => {
  refuses(withDb([null, ...steady(100).slice(1)]), 'series.db.qps tick 0 is not a finite number');
});

test('an infinite reading is refused', () => {
  refuses(withDb(readings(100, { 9: Infinity })), 'series.db.qps tick 9 is not a finite number');
});

test("a document's own metric may go below zero", () => {
  assert.doesNotThrow(() => readDoc(withDb(steady(-40))));
});

test('latency under 0.1 ms is refused, with the tick, the value and the limit', () => {
  refuses(shopWithCache('latency_ms', [0.05, ...steady(20).slice(1)]), 'series.cache.latency_ms tick 0 is 0.05, but latency_ms must be at least 0.1');
});

test('latency of exactly 0.1 ms is accepted', () => {
  assert.doesNotThrow(() => readDoc(shopWithCache('latency_ms', steady(0.1))));
});

test('an error rate above 1 is refused', () => {
  refuses(shopWithCache('error_rate', readings(0.01, { 7: 1.5 })), 'series.cache.error_rate tick 7 is 1.5, but error_rate must be between 0 and 1');
});

test('an error rate below 0 is refused', () => {
  refuses(shopWithCache('error_rate', readings(0.01, { 7: -0.1 })), 'series.cache.error_rate tick 7 is -0.1, but error_rate must be between 0 and 1');
});

test('error rates of exactly 0 and exactly 1 are accepted', () => {
  assert.doesNotThrow(() => readDoc(shopWithCache('error_rate', readings(0, { 100: 1 }))));
});

test('CPU above 100% is refused', () => {
  refuses(shopWithCache('cpu_pct', readings(30, { 61: 100.5 })), 'series.cache.cpu_pct tick 61 is 100.5, but cpu_pct must be between 0 and 100');
});

test('CPU below 0% is refused', () => {
  refuses(shopWithCache('cpu_pct', readings(30, { 61: -1 })), 'series.cache.cpu_pct tick 61 is -1, but cpu_pct must be between 0 and 100');
});

test('CPU of exactly 0% and exactly 100% is accepted', () => {
  assert.doesNotThrow(() => readDoc(shopWithCache('cpu_pct', readings(0, { 100: 100 }))));
});

test('memory under 1 MB is refused', () => {
  refuses(shopWithCache('memory_mb', readings(200, { 2: 0.5 })), 'series.cache.memory_mb tick 2 is 0.5, but memory_mb must be at least 1');
});

test('memory of exactly 1 MB is accepted', () => {
  assert.doesNotThrow(() => readDoc(shopWithCache('memory_mb', steady(1))));
});

test("one of the shop's four metric names keeps its limits in a document with its own metrics", () => {
  refuses(twoServices({ metrics: ['error_rate'], series: { api: { error_rate: steady(0) }, db: { error_rate: steady(2) } } }),
    'series.db.error_rate tick 0 is 2, but error_rate must be between 0 and 1');
});

// --- readDoc: the logs ----------------------------------------------------------------------------------------

test('a document with no logs has none', () => {
  assert.deepEqual(readDoc(twoServices()).logs, []);
});

test('logs given as an object are refused', () => {
  refuses(twoServices({ logs: { 0: line() } }), 'logs must be a list of at most 2000 lines');
});

test('logs given as null are refused, as the server refuses them',
  { todo: 'readDoc reads a null logs as no logs (doc.logs ?? []); the engine of record refuses it: logs may be left out, but not null' }, () => {
    refuses(twoServices({ logs: null }), 'logs must be a list of at most 2000 lines');
  });

test('2000 log lines are accepted', () => {
  assert.equal(readDoc(twoServices({ logs: Array(2000).fill(line()) })).logs.length, 2000);
});

test('2001 log lines are refused', () => {
  refuses(twoServices({ logs: Array(2001).fill(line()) }), 'logs must be a list of at most 2000 lines');
});

test('a log line that is not an object is refused, by its place in the list', () => {
  refuses(twoServices({ logs: [line(), 'request failed'] }), 'logs.1 must have tick, service, level and text only');
});

test('a log line with one field too many is refused', () => {
  refuses(twoServices({ logs: [line({ about: 'db' })] }), 'logs.0 must have tick, service, level and text only');
});

test('a log line keeps its tick, service, level and text, and gains the service it is about', () => {
  const inc = readDoc(twoServices({ logs: [line({ tick: 61, service: 'api', level: 'WARN', text: 'db is slow' })] }));

  assert.deepEqual(inc.logs, [{ tick: 61, service: 'api', level: 'WARN', text: 'db is slow', about: 'db' }]);
});

test('log ticks 0 and 119 are both accepted', () => {
  const inc = readDoc(twoServices({ logs: [line({ tick: 0 }), line({ tick: 119 })] }));

  assert.deepEqual(inc.logs.map((l) => l.tick), [0, 119]);
});

test('a log tick of 120 is refused', () => {
  refuses(twoServices({ logs: [line({ tick: 120 })] }), 'logs.0.tick must be 0 to 119');
});

test('a log tick below zero is refused', () => {
  refuses(twoServices({ logs: [line({ tick: -1 })] }), 'logs.0.tick must be 0 to 119');
});

test('a log tick that is not a whole number is refused', () => {
  refuses(twoServices({ logs: [line({ tick: 61.5 })] }), 'logs.0.tick must be 0 to 119');
});

test('a log line written by a service the document does not have is refused', () => {
  refuses(twoServices({ logs: [line({ service: 'ghost' })] }), 'logs.0.service "ghost" is not one of the services');
});

test('a log line whose service is not text is refused', () => {
  refuses(twoServices({ logs: [line({ service: 7 })] }), 'logs.0.service 7 is not one of the services');
});

test('a log level outside INFO, WARN and ERROR is refused', () => {
  refuses(twoServices({ logs: [line({ level: 'DEBUG' })] }), 'logs.0.level must be INFO, WARN or ERROR');
});

test('INFO, WARN and ERROR are each accepted as a level', () => {
  const inc = readDoc(twoServices({ logs: [line({ level: 'INFO' }), line({ level: 'WARN' }), line({ level: 'ERROR' })] }));

  assert.deepEqual(inc.logs.map((l) => l.level), ['INFO', 'WARN', 'ERROR']);
});

test('an empty log text is refused', () => {
  refuses(twoServices({ logs: [line({ text: '' })] }), 'logs.0.text must be 1 to 500 characters');
});

test('a log text given as a list of words is refused: it must be text', () => {
  refuses(twoServices({ logs: [line({ text: ['request', 'failed'] })] }), 'logs.0.text must be 1 to 500 characters');
});

test('a log text of 500 characters is accepted', () => {
  assert.equal(readDoc(twoServices({ logs: [line({ text: 'x'.repeat(500) })] })).logs[0].text.length, 500);
});

test('a log text of 501 characters is refused', () => {
  refuses(twoServices({ logs: [line({ text: 'x'.repeat(501) })] }), 'logs.0.text must be 1 to 500 characters');
});

test('log lines are put in tick order, whatever order they came in', () => {
  const inc = readDoc(twoServices({ logs: [line({ tick: 90 }), line({ tick: 61 }), line({ tick: 75 })] }));

  assert.deepEqual(inc.logs.map((l) => l.tick), [61, 75, 90]);
});

test('lines of the same tick keep the order they came in', () => {
  const inc = readDoc(twoServices({ logs: [line({ tick: 70, text: 'first' }), line({ tick: 61, text: 'earlier' }), line({ tick: 70, text: 'second' }), line({ tick: 70, text: 'third' })] }));

  assert.deepEqual(inc.logs.map((l) => l.text), ['earlier', 'first', 'second', 'third']);
});

test("with its own call graph, a line naming a service's RPC is about that service", () => {
  const inc = readDoc(twoServices({ rpc: { db: 'Query' }, logs: [line({ service: 'api', text: 'rpc Query timed out' })] }));

  assert.equal(inc.logs[0].about, 'db');
});

test("with its own call graph, the shop's names mean nothing: a line naming Charge is about its writer", () => {
  const inc = readDoc(twoServices({ logs: [line({ service: 'api', text: 'rpc Charge failed for cart' })] }));

  assert.equal(inc.logs[0].about, 'api');
});

test("with no call graph, each of the shop's eleven RPC names points at the service that serves it", () => {
  const rpcs = ['Render', 'ListRecommendations', 'PlaceOrder', 'GetQuote', 'ListProducts', 'GetCart', 'Charge', 'SendConfirmation', 'Convert', 'Query', 'Get'];
  const complaints = rpcs.map((rpc) => line({ service: rpc === 'Render' ? 'cart' : 'frontend', text: `rpc ${rpc} failed` }));

  const inc = readDoc(shop({ logs: complaints }));

  assert.deepEqual(inc.logs.map((l) => l.about), ['frontend', 'recommend', 'checkout', 'shipping', 'catalog', 'cart', 'payment', 'email', 'currency', 'db', 'cache']);
});

test("with no call graph, a line is read against the shop's service names", () => {
  const inc = readDoc(shop({ logs: [line({ service: 'cart', text: 'timeout waiting for cache' })] }));

  assert.equal(inc.logs[0].about, 'cache');
});
