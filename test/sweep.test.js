// The hourly sweep (src/sweep.js, manifest.yml's sherlog-sweep): a run that stopped making progress is marked failed
// with the reason in plain words, read through the run-times index over a bounded window, never past what it may read,
// and never over a run that moved on meanwhile. Forge's storage is the fake of test/forge-fakes.js, which refuses a
// page of more than 100 rows and a batch of more than 25 keys, as Forge does.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Filter, FilterConditions, Sort, WhereConditions, entityStore, route, setIn } from './forge-fakes.js';

const store = new Map();
const asked = { pages: 0, batches: [] };
let beforeRead = () => {};
let failSet = () => false;
let failBatch = () => false;

const entities = entityStore(store);
mock.module('@forge/kvs', { namedExports: {
  kvs: {
    get: async (k) => { beforeRead(k); return structuredClone(store.get(k)); },
    set: async (k, v, o) => { if (failSet(k)) throw new Error('storage is down'); return setIn(store)(k, v, o); },
    ...entities,
    entity: (name) => {
      const entity = entities.entity(name);
      return { ...entity, query: () => {
        const builder = entity.query();
        const getMany = builder.getMany;
        builder.getMany = async () => { asked.pages += 1; return getMany(); };
        return builder;
      } };
    },
    batchGet: async (items) => {
      asked.batches.push(items.length);
      const got = await entities.batchGet(items);
      const failed = got.successfulKeys.filter((r) => failBatch(r.key));
      return { successfulKeys: got.successfulKeys.filter((r) => !failed.includes(r)),
        failedKeys: failed.map((r) => ({ key: r.key, error: { code: 'INTERNAL_SERVER_ERROR', message: 'down' } })) };
    },
  },
  WhereConditions, Filter, FilterConditions, Sort,
} });
mock.module('@forge/events', { namedExports: { Queue: class { async push() {} }, InvocationError: class {}, InvocationErrorCode: {} } });
mock.module('@forge/llm', { namedExports: { list: async () => null, chat: async () => { throw new Error('no model in tests'); } } });
mock.module('@forge/resolver', { defaultExport: class { define() {} getDefinitions() { return {}; } } });
mock.module('@forge/api', { defaultExport: {}, namedExports: { route, fetch: async () => { throw new Error('no network in tests'); } } });

const { sweep } = await import('../src/index.js');
const { STALE_MS } = await import('../src/start.js');
const { STOPPED } = await import('../src/sweep.js');

const MINUTE = 60_000;
/** A run kept as saveRun keeps it: the run, and its time in the run-times index, in whole seconds. */
function keep(issueKey, run) {
  store.set(`run:${issueKey}`, run);
  store.set(`run-times/${issueKey}`, { updatedAt: Math.floor(run.updatedAt / 1000) });
}
const working = (phase, ago, more = {}) => ({ phase, kind: 'monitoring', requestId: `R-${phase}-${ago}`, by: 'automation',
  startedAt: Date.now() - ago - MINUTE, updatedAt: Date.now() - ago, ...more });
const logs = (t) => ({ log: t.mock.method(console, 'log', () => {}), error: t.mock.method(console, 'error', () => {}) });
const said = (mocked) => mocked.mock.calls.map((c) => c.arguments.map(String).join(' '));

beforeEach(() => {
  store.clear();
  asked.pages = 0;
  asked.batches = [];
  beforeRead = () => {};
  failSet = () => false;
  failBatch = () => false;
});

test('a run with no progress past the stale limit is marked failed with a plain reason; finished and live runs are left alone', async (t) => {
  const { log, error } = logs(t);
  const reads = [];
  beforeRead = (k) => reads.push(k);
  const stuck = working('investigating', STALE_MS + MINUTE, { trail: [{ id: 'c1', call: 'get_metric(cart)', saw: 'p99 120 ms' }] });
  const lost = working('queued', 3 * 60 * MINUTE); // its queue job never came
  keep('INC-1', stuck);
  keep('INC-2', lost);
  keep('INC-3', working('investigating', 2 * MINUTE)); // still working
  keep('INC-4', working('done', 30 * MINUTE));
  keep('INC-5', working('failed', 30 * MINUTE, { error: 'Jira refused the comment.' }));
  const untouched = ['INC-3', 'INC-4', 'INC-5'].map((k) => structuredClone(store.get(`run:${k}`)));

  await sweep({ context: {} });

  assert.deepEqual(store.get('run:INC-1'), { ...stuck, phase: 'failed', error: STOPPED, sweptAt: store.get('run:INC-1').sweptAt });
  assert.ok(Math.abs(store.get('run:INC-1').sweptAt - Date.now()) < 5000);
  assert.deepEqual(store.get('run:INC-2'), { ...lost, phase: 'failed', error: STOPPED, sweptAt: store.get('run:INC-2').sweptAt });
  assert.deepEqual(['INC-3', 'INC-4', 'INC-5'].map((k) => store.get(`run:${k}`)), untouched);
  // the run keeps its time, and its place on the dashboard: only its phase and reason change
  assert.equal(store.get('run-times/INC-1').updatedAt, Math.floor(stuck.updatedAt / 1000));
  assert.equal(STOPPED, 'This run stopped without finishing: it made no progress for 8 minutes. Start it again in the Sherlog panel.');
  assert.deepEqual(said(log), ['sherlog sweep marked a stopped run failed INC-1 investigating', 'sherlog sweep marked a stopped run failed INC-2 queued',
    'sherlog sweep done: 2 marked failed of 4 runs read']);
  assert.deepEqual(said(error), []);
  assert.deepEqual(reads, ['run:INC-1', 'run:INC-2'], 'only the runs that stopped are read again');
});

test('reads are bounded: the window from a day and an hour before the stale limit to it, at most 300 rows, in batches of 25', async (t) => {
  logs(t);
  for (let i = 0; i < 400; i += 1) keep(`OPS-${i + 1}`, working('investigating', STALE_MS + (i + 1) * MINUTE));
  keep('OLD-1', working('investigating', 26 * 60 * MINUTE)); // stopped long before the window: a sweep an hour after it saw it
  keep('NEW-1', working('investigating', STALE_MS - MINUTE)); // not stale yet

  await sweep({ context: {} });

  assert.equal(asked.pages, 3);
  assert.deepEqual(asked.batches, Array(12).fill(25));
  const marked = [...store].filter(([k, v]) => k.startsWith('run:') && v.phase === 'failed').map(([k]) => k.slice(4));
  assert.equal(marked.length, 300);
  // the newest stale first: the 300 that stopped most recently
  assert.deepEqual(marked.map((k) => Number(k.slice(4))).sort((a, b) => a - b), Array.from({ length: 300 }, (_, i) => i + 1));
  assert.equal(store.get('run:OLD-1').phase, 'investigating');
  assert.equal(store.get('run:NEW-1').phase, 'investigating');
});

test('the window reaches back exactly a day and an hour before the stale limit, and ends at it', async (t) => {
  logs(t);
  const edge = Date.now() - STALE_MS;
  keep('INC-1', working('recording', Date.now() - (edge - 25 * 60 * MINUTE) + 2000)); // just outside the window
  keep('INC-2', working('recording', Date.now() - (edge - 25 * 60 * MINUTE) - 2000)); // just inside it
  keep('INC-3', working('recording', STALE_MS + 2000)); // just stale
  keep('INC-4', working('recording', STALE_MS - 2000)); // not yet
  await sweep({ context: {} });
  assert.deepEqual(['INC-1', 'INC-2', 'INC-3', 'INC-4'].map((k) => store.get(`run:${k}`).phase), ['recording', 'failed', 'failed', 'recording']);
});

test('stale means more than 8 minutes with no progress, to the millisecond', async (t) => {
  logs(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-05T09:30:00.500Z') });
  keep('INC-1', working('investigating', STALE_MS));
  keep('INC-2', working('investigating', STALE_MS + 1));
  await sweep({ context: {} });
  assert.deepEqual([store.get('run:INC-1').phase, store.get('run:INC-2').phase], ['investigating', 'failed']);
});

test('a run that moved on after it was read is never marked: a new run, or progress saved meanwhile', async (t) => {
  const { log } = logs(t);
  keep('INC-1', working('investigating', STALE_MS + MINUTE));
  keep('INC-2', working('investigating', STALE_MS + MINUTE));
  keep('INC-3', working('investigating', STALE_MS + MINUTE));
  const read = new Set();
  beforeRead = (k) => {
    if (read.has(k)) return;
    read.add(k);
    if (k === 'run:INC-1') store.set(k, { ...store.get(k), requestId: 'R-new', phase: 'queued', updatedAt: Date.now() }); // a new run took its place
    if (k === 'run:INC-2') store.set(k, { ...store.get(k), updatedAt: Date.now() }); // the consumer saved progress
    if (k === 'run:INC-3') store.delete(k); // gone
  };
  await sweep({ context: {} });
  assert.deepEqual([store.get('run:INC-1').phase, store.get('run:INC-2').phase, store.has('run:INC-3')], ['queued', 'investigating', false]);
  assert.equal(said(log).at(-1), 'sherlog sweep done: 0 marked failed of 3 runs read');
});

test('a run storage would not give or would not take is logged and the others still swept; nothing is thrown', async (t) => {
  const { error, log } = logs(t);
  keep('INC-1', working('investigating', STALE_MS + MINUTE));
  keep('INC-2', working('investigating', STALE_MS + 2 * MINUTE));
  keep('INC-3', working('investigating', STALE_MS + 3 * MINUTE));
  keep('INC-4', working('investigating', STALE_MS + 4 * MINUTE));
  failBatch = (k) => k === 'run:INC-2' || k === 'run:INC-4';
  failSet = (k) => k === 'run:INC-1';
  await sweep({ context: {} });
  assert.deepEqual([1, 2, 3, 4].map((n) => store.get(`run:INC-${n}`).phase), ['investigating', 'investigating', 'failed', 'investigating']);
  assert.deepEqual(said(error), ['sherlog sweep could not read runs run:INC-2: INTERNAL_SERVER_ERROR, run:INC-4: INTERNAL_SERVER_ERROR',
    'sherlog sweep could not mark INC-1 Error: storage is down']);
  assert.equal(said(log).at(-1), 'sherlog sweep done: 1 marked failed of 2 runs read');
  // the index itself unreadable: logged, and the sweep ends quietly
  store.clear();
  const entity = (await import('@forge/kvs')).kvs.entity;
  t.mock.method((await import('@forge/kvs')).kvs, 'entity', () => ({ ...entity('run-times'), query: () => { throw new Error('index down'); } }));
  await sweep({ context: {} });
  assert.equal(said(error).at(-1), 'sherlog sweep failed Error: index down');
});
