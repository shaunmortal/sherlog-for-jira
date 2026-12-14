// The Forge-only edition (editions/forge-only): its manifest against the rules `forge eligibility` reports for Runs on
// Atlassian and against the full edition's manifest, and its switch on the server, with Forge mocked as in
// index.test.js and every fetch noted: the lab is never asked, no store but the bundled demo store is read, and the
// settings refuse any other store.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { Filter, FilterConditions, Sort, entityStore, mypermissions, queryIn, route, setIn } from './forge-fakes.js';
import { DATADOG_QUERIES, DEMO_URL } from '../src/settings.js';
import { NO_LAB, NO_STORE, noEgress } from '../src/edition.js';
import { INTAKE_PER_HOUR } from '../src/limits.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const MAIN = read('manifest.yml');
const EDITION = read('editions/forge-only/manifest.yml');

/** The keys directly under a top-level key (or the top-level keys), by the manifest's indentation. */
function keysUnder(manifest, top) {
  const lines = manifest.split('\n');
  if (!top) return lines.map((l) => /^([\w-]+):/.exec(l)?.[1]).filter(Boolean);
  const from = lines.indexOf(`${top}:`) + 1;
  const to = lines.findIndex((l, i) => i >= from && /^\S/.test(l));
  return lines.slice(from, to < 0 ? undefined : to).map((l) => /^ {2}([\w:-]+):/.exec(l)?.[1]).filter(Boolean);
}
const moduleKeys = (manifest) => [...manifest.matchAll(/^\s*- key: ([\w-]+)$/gm)].map((m) => m[1]);
const DRILL = ['start-sherlog-drill', 'act-drill']; // the Rovo drill action and its function, which only the lab answers

// --- the manifest: what `forge eligibility` reads, and the full edition's manifest less the lab --------------------

// `forge eligibility` prints the platform's verdict on these rules (the CLI holds only their names, in
// @forge/cli-shared's text.js; the platform decides). Each is checked here on what in a manifest can trigger it.
test('HAS_DEFINED_EGRESS: the edition declares no external permission at all, so no fetch, no configurable egress', () => {
  assert.deepEqual(keysUnder(EDITION, 'permissions'), ['scopes']);
  assert.doesNotMatch(EDITION, /^\s*(external|fetch|backend|client|configurable):/m);
  // no address of any host, but the dashboard gadget's thumbnail: "The absolute URL of the icon that's displayed next to
  // the gadget's name and description in the list of gadgets that can be added to a dashboard" (Forge's
  // jira:dashboardGadget reference), which Jira draws and the app never fetches: the reference's own example icon
  const THUMBNAIL = '      thumbnail: https://developer.atlassian.com/platform/forge/images/icons/issue-panel-icon.svg';
  assert.deepEqual([...EDITION.matchAll(/^.*https?:\/\/.*$/gm)].map((m) => m[0]), [THUMBNAIL], 'no other address of any host');
  assert.ok(moduleBlock(EDITION, 'jira:dashboardGadget').split('\n').includes(THUMBNAIL), "it is the gadget's thumbnail");
  assert.match(MAIN, /^ {2}external:$/m, 'the full edition still declares its egress, so this test reads the right file');
});

test('HAS_REMOTES, HAS_CONNECT_MODULES, HAS_EXPOSED_CREDENTIALS: no remotes, no Connect modules, no providers', () => {
  assert.deepEqual(keysUnder(EDITION), ['modules', 'resources', 'app', 'permissions']);
  const modules = keysUnder(EDITION, 'modules');
  for (const banned of ['remote', 'endpoint', 'connectToForgeMigration']) assert.ok(!modules.includes(banned), banned);
  assert.deepEqual(modules.filter((m) => m.startsWith('connect-')), []);
  assert.ok(!keysUnder(EDITION, 'app').includes('connect'), 'no app.connect (Connect on Forge)');
});

/** The text of a module's block under `modules:` (its entries, at four spaces in), comments left out; '' when none. */
function moduleBlock(manifest, name) {
  const lines = manifest.split('\n');
  const from = lines.indexOf(`  ${name}:`);
  if (from < 0) return '';
  const to = lines.findIndex((l, i) => i > from && /^ {0,2}\S/.test(l));
  return lines.slice(from + 1, to).filter((l) => !/^ *#/.test(l)).join('\n');
}

test('HAS_EGRESS_WEBTRIGGER_MODULE: both web triggers are static, answering only their fixed outputs, and they are the ones the code names', async () => {
  const intake = await import('../src/intake.js');
  const guard = await import('../src/deploy-guard.js');
  const STATUSES = {
    'sherlog-intake': { accepted: 202, 'not-post': 405, unauthorized: 401, 'bad-request': 400, 'too-large': 413, 'rate-limited': 429, 'not-set-up': 409, failed: 500 },
    'sherlog-deploy-guard': { clear: 200, held: 409, 'clear-unchecked': 200, 'held-unchecked': 503, unauthorized: 401, 'bad-request': 400,
      'too-large': 413, 'rate-limited': 429, failed: 500 },
  };
  const CODE = { 'sherlog-intake': intake, 'sherlog-deploy-guard': guard };
  for (const manifest of [EDITION, MAIN]) {
    // each trigger's own entry: from its key to the next trigger's
    const triggers = moduleBlock(manifest, 'webtrigger').split(/^(?= {4}- key: )/m).filter((t) => t.startsWith('    - key: '));
    const keyOf = (trigger) => /^ {4}- key: ([\w-]+)$/m.exec(trigger)[1];
    assert.deepEqual(triggers.map(keyOf), ['sherlog-intake', 'sherlog-deploy-guard']);
    for (const trigger of triggers) {
      const key = keyOf(trigger);
      assert.match(trigger, /^ {6}urlFormat: v2\n {6}response:\n {8}type: static\n {8}outputs:$/m, key);
      assert.doesNotMatch(trigger, /dynamic|endpoint:/);
      // every output has a key and a status code, as Forge requires of a static one, and fixed words, with no host named
      const outputs = [...trigger.matchAll(/^ {10}- key: ([\w-]+)\n {12}statusCode: (\d{3})\n {12}contentType: text\/plain\n {12}body: "([^"]+)"$/gm)];
      assert.equal(outputs.length, [...trigger.matchAll(/^ {10}- key:/gm)].length, 'each output has a key, a status code, a type and words');
      assert.deepEqual(outputs.map((o) => o[1]).sort(), Object.values(CODE[key].OUT).sort(), key);
      assert.deepEqual(Object.fromEntries(outputs.map((o) => [o[1], Number(o[2])])), STATUSES[key], key);
      assert.ok(outputs.every((o) => !/https?:|\{|\$/.test(o[3])), 'no address and nothing filled in');
      assert.match(outputs.find((o) => o[1] === 'rate-limited')[3], new RegExp(`its ${INTAKE_PER_HOUR} requests for this hour`));
      if (key === 'sherlog-deploy-guard') {
        const words = Object.fromEntries(outputs.map((o) => [o[1], o[3]]));
        assert.match(trigger, /^ {6}function: deploy-guard$/m);
        assert.match(words['too-large'], new RegExp(`over ${guard.MAX_GUARD_BYTES.toLocaleString('en')} bytes`));
        assert.match(words.held, /^Held: an open incident names this service as its root cause and Sherlog has not verified its fix\./);
        assert.match(words['clear-unchecked'], /^Not checked: /, 'a 200 that says it was not checked');
      }
    }
  }
  assert.equal(moduleBlock(EDITION, 'webtrigger'), moduleBlock(MAIN, 'webtrigger'), 'the same in both editions');
});

test('HAS_NON_DARE_COMPLIANT_SQL_MODULE: no SQL; storage is KVS and custom entities', () => {
  assert.ok(!keysUnder(EDITION, 'modules').includes('sql'));
  assert.deepEqual(keysUnder(EDITION, 'permissions'), ['scopes']);
  assert.match(EDITION, /^ {2}storage:\n {4}entities:/m);
});

test('the hourly sweep is a scheduled trigger in both editions', () => {
  for (const manifest of [EDITION, MAIN]) {
    assert.match(moduleBlock(manifest, 'scheduledTrigger'), /^ {4}- key: sherlog-sweep\n {6}function: sweep\n {6}interval: hour$/);
  }
});

test('the edition has every module of the full edition but the drill action, the same scopes and runtime', () => {
  assert.deepEqual(moduleKeys(EDITION), moduleKeys(MAIN).filter((key) => !DRILL.includes(key)));
  assert.deepEqual(keysUnder(EDITION, 'modules'), keysUnder(MAIN, 'modules'));
  const scopes = (m) => /^ {2}scopes:\n((?: {4}- .*\n)+)/m.exec(m)[1];
  assert.equal(scopes(EDITION), scopes(MAIN));
  const tail = (m) => m.slice(m.indexOf('\napp:\n'), m.indexOf('\n  id: ')).replace(/\n *#.*/g, '');
  assert.equal(tail(EDITION), tail(MAIN), 'app: compatibility, Rovo, runtime and storage as the full edition');
  assert.doesNotMatch(EDITION, /start-sherlog-drill|startDrillAction|Run a Sherlog drill/);
  assert.match(EDITION, /this edition has no lab/);
});

test("every function is the edition's entry's, and the entry passes on exactly those of src/index.js", async () => {
  const named = [...EDITION.matchAll(/handler: ([\w-]+)\.(\w+)/g)];
  assert.ok(named.every(([, file]) => file === 'forge-only'));
  assert.deepEqual(named.map(([, , name]) => name).sort(),
    [...MAIN.matchAll(/handler: index\.(\w+)/g)].map((m) => m[1]).filter((name) => name !== 'startDrillAction').sort());
});

test("the app id is a placeholder in the shape the CLI accepts, never the full edition's own", () => {
  const id = (m) => /^ {2}id: (\S+)$/m.exec(m)[1];
  assert.match(id(EDITION), /^ari:cloud:ecosystem::app\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(id(EDITION), id(MAIN));
});

test("the edition's src/ and static/ are the repository's own, so its resources and handlers are the same files", () => {
  for (const dir of ['src', 'static', 'package.json']) {
    assert.equal(realpathSync(new URL(`../editions/forge-only/${dir}`, import.meta.url)), realpathSync(new URL(`../${dir}`, import.meta.url)));
  }
});

// --- the switch, on the server ------------------------------------------------------------------------------------

test("Forge's fetch is imported by src/shared.js alone, so its two guards stand before every request Sherlog makes", () => {
  const files = readdirSync(new URL('../src', import.meta.url), { recursive: true }).filter((f) => /\.jsx?$/.test(f));
  const source = (f) => read(`src/${f}`);
  const using = (pattern) => files.filter((f) => pattern.test(source(f))).sort();
  // a bare fetch( call, Forge's fetch imported, or the API's or the runtime's own; sherlog.js calls the fetch it is given
  assert.deepEqual(using(/(?:^|[^\w.])fetch\(|import[^;]*\bfetch\b[^;]*from|\b(?:api|globalThis)\.fetch\b/m), ['shared.js', 'sherlog.js']);
  assert.deepEqual(using(/\bmakeClient\b/), ['shared.js', 'sherlog.js']);
  assert.match(source('shared.js'), /makeClient\(\{ fetch: noEgress\(\) \? refuseLab : fetch,/);
  assert.match(source('shared.js'), /if \(noEgress\(\)\) throw new SherlogError\(NO_STORE\);\n {2}let res;\n {2}try \{\n {4}res = await fetch\(url/);
});

const store = new Map();
const secrets = new Map();
const pushed = [];
const defs = {};
const fetched = []; // every URL anything asked Forge's fetch for: none, in this edition
let jira = async () => ({ ok: true, status: 200, json: async () => ({}) });

mock.module('@forge/kvs', { namedExports: {
  kvs: { get: async (k) => store.get(k), set: setIn(store), ...entityStore(store),
    getSecret: async (k) => secrets.get(k), setSecret: async (k, v) => { secrets.set(k, v); }, deleteSecret: async (k) => { secrets.delete(k); },
    query: queryIn(store) },
  WhereConditions: { beginsWith: (prefix) => ({ prefix }) }, Filter, FilterConditions, Sort,
} });
mock.module('@forge/llm', { namedExports: { list: async () => null, chat: async () => { throw new Error('no model in tests'); } } });
mock.module('@forge/events', { namedExports: {
  Queue: class { async push(e) { pushed.push(e); } },
  InvocationError: class {},
  InvocationErrorCode: {},
} });
mock.module('@forge/resolver', { defaultExport: class { define(name, fn) { defs[name] = fn; } getDefinitions() { return defs; } } });
mock.module('@forge/api', {
  defaultExport: {
    asUser: () => ({ requestJira: (p, o) => mypermissions(p, new Set()) ?? jira(p, o) }),
    asApp: () => ({ requestJira: (p, o) => jira(p, o) }),
  },
  namedExports: { fetch: async (url) => { fetched.push(String(url)); throw new Error('no network in tests'); }, route },
});

const ok = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
const index = await import('../src/index.js');
const offBefore = noEgress(); // the full edition's entry leaves it off
const edition = await import('../src/forge-only.js');
const { datadogGet, lokiGet, storeGet } = await import('../src/shared.js');
const call = (name, payload = {}) => defs[name]({ payload, context: { cloudId: 'c1', extension: { issue: { key: 'INC-1' } } } });
const TEAM_STORE = { url: 'https://prom.example.com', config: { queries: { latency_ms: 'a', error_rate: 'b', cpu_pct: 'c', memory_mb: 'd' } } };

beforeEach(() => {
  store.clear(); secrets.clear(); pushed.length = 0; fetched.length = 0;
  jira = async (path) => (String(path).includes('mypermissions') ? ok({ permissions: { ADMINISTER: { havePermission: true } } }) : ok({}));
});

test("the switch is off until the edition's entry loads; the entry then turns it on and passes on src/index.js's own functions", () => {
  assert.equal(offBefore, false);
  assert.equal(noEgress(), true);
  const names = [...EDITION.matchAll(/handler: forge-only\.(\w+)/g)].map((m) => m[1]);
  assert.deepEqual(Object.keys(edition).sort(), names.sort());
  for (const name of names) assert.equal(edition[name], index[name], name);
});

test("the panel's demos ask no lab: no drills and no Moriarty, and nothing is fetched", async () => {
  assert.deepEqual(await call('meta'), { labOn: false, noEgress: true, services: [], faults: [] });
  assert.deepEqual(fetched, []);
});

test('a drill or Moriarty asked for anyway fails with the reason, before anything is sent to the lab', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  for (const request of [{ kind: 'drill', service: 'cart', fault: 'latency' }, { kind: 'moriarty' }]) {
    store.clear();
    pushed.length = 0;
    assert.equal((await call('start', request)).phase, 'queued');
    await index.runJob(pushed[0]);
    assert.deepEqual([store.get('run:INC-1').phase, store.get('run:INC-1').error], ['failed', NO_LAB]);
  }
  assert.deepEqual(fetched, []);
});

test('settings refuse any store but the demo store, on the server, with what to do instead; nothing is kept or fetched', async () => {
  for (const name of ['settings:save', 'settings:test', 'settings:graph']) {
    assert.deepEqual(await call(name, { ...TEAM_STORE, token: 't0k' }), { error: NO_STORE }, name);
    assert.deepEqual(await call(name, {}), { error: NO_STORE }, `${name} with no URL`);
  }
  // a Loki is a fetch over the internet too, even beside the demo store
  const loki = { url: DEMO_URL, lokiUrl: 'https://logs.example.com', lokiQuery: '{service_name="$service"}', lokiToken: 't0k' };
  for (const name of ['settings:save', 'settings:test']) assert.deepEqual(await call(name, loki), { error: NO_STORE }, `${name} with a Loki`);
  // Datadog is a store over the internet too: refused as a store URL is, even named beside the demo store's
  const datadog = { source: 'datadog', datadog: { site: 'datadoghq.com', tag: 'service', queries: DATADOG_QUERIES }, datadogApiKey: 'k1', datadogAppKey: 'k2' };
  for (const name of ['settings:save', 'settings:test', 'settings:graph']) {
    assert.deepEqual(await call(name, datadog), { error: NO_STORE }, `${name} with Datadog`);
    assert.deepEqual(await call(name, { ...datadog, url: DEMO_URL }), { error: NO_STORE }, `${name} with Datadog and the demo store's URL`);
    assert.deepEqual(await defs[name]({ context: { cloudId: 'c1' } }), { error: NO_STORE }, `${name} with nothing sent`);
  }
  assert.equal(store.get('source'), undefined);
  assert.equal(secrets.size, 0);
  assert.deepEqual(fetched, []);
});

test("a fresh site's settings say it is this edition; the demo store is saved and tested, from the app itself", async () => {
  assert.deepEqual(await call('settings:get'), { url: '', config: null, auto: true, demo: false, nothingStandsOut: false,
    hasToken: false, lokiUrl: '', lokiQuery: '', hasLokiToken: false, gateFailsClosed: false, gateSeparateDuties: false, gateSeen: null, gate: null,
    noEgress: true });
  assert.deepEqual(await call('source:status'), { connected: false, demo: false, auto: true, noEgress: true });
  assert.deepEqual(await call('settings:save', { url: ` ${DEMO_URL}// `, gateFailsClosed: true }), { saved: true, demo: true });
  assert.deepEqual(await call('source:status'), { connected: true, demo: true, auto: true, noEgress: true });
  const tested = await call('settings:test', { url: DEMO_URL });
  assert.equal(tested.error, undefined);
  assert.ok(tested.services.length > 0);
  assert.deepEqual(fetched, []);
});

test('Datadog kept in storage anyway is never fetched: the run fails with the reason, and nothing is sent', async (t) => {
  t.mock.method(console, 'error', () => {});
  store.set('source', { url: 'https://api.datadoghq.com', auto: true, demo: false,
    datadog: { site: 'datadoghq.com', tag: 'service', queries: DATADOG_QUERIES } });
  secrets.set('datadog-api-key', 'k1');
  secrets.set('datadog-application-key', 'k2');
  // 10 minutes that ended 2 minutes ago, so the run need not wait for Datadog's newest points
  assert.equal((await call('start', { kind: 'monitoring', end: Date.now() / 1000 - 120 })).phase, 'queued');
  await index.runJob(pushed[0]);
  assert.deepEqual([store.get('run:INC-1').phase, store.get('run:INC-1').error], ['failed', NO_STORE]);
  assert.deepEqual(fetched, []);
});

test('a team store kept in storage anyway is never fetched: the run fails with the reason, and the demo store still answers', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  store.set('source', { ...TEAM_STORE, auto: true, demo: false });
  assert.equal((await call('start', { kind: 'monitoring' })).phase, 'queued');
  await index.runJob(pushed[0]);
  assert.deepEqual([store.get('run:INC-1').phase, store.get('run:INC-1').error], ['failed', NO_STORE]);
  await assert.rejects(storeGet('t0k')('https://prom.example.com/api/v1/query_range?query=up'), { message: NO_STORE });
  await assert.rejects(lokiGet('t0k')('https://logs.example.com/loki/api/v1/query_range?query=x'), { message: NO_STORE });
  await assert.rejects(datadogGet({ api: 'k1', app: 'k2' })('https://api.datadoghq.com/api/v1/query?from=0&to=600&query=x'), { message: NO_STORE });
  const now = Math.floor(Date.now() / 1000);
  const demo = await storeGet(null)(`${DEMO_URL}/api/v1/query_range?query=${encodeURIComponent('up')}&start=${now - 600}&end=${now}&step=15`);
  assert.ok(demo);
  assert.deepEqual(fetched, []);
});
