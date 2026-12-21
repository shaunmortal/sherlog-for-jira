// Incident memory, "Seen before" (src/seen-before.js): which earlier runs count as the same incident and in what
// order, then through src/index.js with Forge's storage and Jira and Confluence APIs replaced by small fakes (as in
// index-actions.test.js): only issues the person can see, at most five and how many more, and the same list in the
// post-incident review and in Rovo's answer.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Filter, FilterConditions, Sort, entityStore, mypermissions, queryIn, route, setIn } from './forge-fakes.js';
import { slim } from '../src/dashboard.js';
import { demoTruth } from '../src/demo-store.js';
import { seenLine, toPirAdf } from '../src/report.js';

const store = new Map();
const defs = {};
let jira = async () => ({ ok: true, status: 200, json: async () => ({}) });

mock.module('@forge/kvs', {
  namedExports: {
    kvs: { get: async (k) => store.get(k), set: setIn(store), delete: async (k) => { store.delete(k); }, ...entityStore(store), query: queryIn(store) },
    WhereConditions: { beginsWith: (prefix) => ({ prefix }) },
    Filter,
    FilterConditions,
    Sort,
  },
});
mock.module('@forge/llm', { namedExports: { list: async () => null, chat: async () => { throw new Error('no model in tests'); } } });
mock.module('@forge/events', { namedExports: { Queue: class {}, InvocationError: class {}, InvocationErrorCode: {} } });
mock.module('@forge/resolver', {
  defaultExport: class { define(name, fn) { defs[name] = fn; } getDefinitions() { return defs; } },
});
mock.module('@forge/api', {
  defaultExport: {
    // the person may edit every work item, so the review is theirs to write
    asUser: () => ({ requestJira: (p, o) => mypermissions(p, new Set()) ?? jira(p, o, 'user'), requestConfluence: (p, o) => jira(p, o, 'user') }),
    asApp: () => ({ requestJira: (p, o) => jira(p, o, 'app') }),
  },
  namedExports: { fetch: async () => { throw new Error('no network in tests'); }, route },
});

const index = await import('../src/index.js');
const { matchesOf } = await import('../src/seen-before.js');
const call = (name, payload = {}, issue = 'INC-9') => defs[name]({ payload, context: { cloudId: 'c1', extension: { issue: { key: issue } } } });
const ok = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });

const NOW = Date.UTC(2026, 11, 5, 10);
const MINUTE = 60_000;

/** A finished run from the team's monitoring, stored as the consumer stores it: `root` answered (or, with
    `handedOver`, only the first suspect), its worst reading `metric`, finished `ago` minutes before NOW. */
function run({ root = 'checkout', metric = 'memory', ago = 0, handedOver = false, ...rest } = {}) {
  const causes = [{ service: root, confidence: handedOver ? 0.6 : 0.9 }];
  return { kind: 'monitoring', phase: 'done', demo: false, requestId: `r-${ago}`, updatedAt: NOW - ago * MINUTE,
    verdict: handedOver ? { answer: null, escalation: 'confidence 60% is below 80%', causes } : { answer: root, causes },
    ...(handedOver ? { firstLook: { by: 'graph', suspects: [{ service: root, metric }] } } : { reading: { service: root, metric } }),
    ...rest };
}
const slimmed = (runs) => Object.entries(runs).map(([key, r]) => slim(`run:${key}`, r));
const keysOf = (current, runs) => matchesOf(slim('run:INC-9', current), slimmed(runs)).map((r) => r.issueKey);

// --- which earlier runs count, and in what order ---------------------------------------------------------------------

test('an earlier incident with the same root cause is seen before: the same reading first, then the newest', () => {
  const runs = { 'INC-1': run({ metric: 'latency_ms', ago: 3 }), 'INC-2': run({ ago: 50 }), 'INC-3': run({ ago: 20 }),
    'INC-4': run({ metric: 'latency_ms', ago: 10 }) };
  assert.deepEqual(keysOf(run(), runs), ['INC-3', 'INC-2', 'INC-1', 'INC-4']);
});

test('an incident whose root cause was another service is not seen before, whatever its reading', () => {
  assert.deepEqual(keysOf(run(), { 'INC-1': run({ root: 'payment', ago: 5 }), 'INC-2': run({ ago: 6 }) }), ['INC-2']);
});

test('a hand-over counts by its first suspect, on either side', () => {
  const runs = { 'INC-1': run({ handedOver: true, ago: 5 }), 'INC-2': run({ handedOver: true, root: 'cart', ago: 6 }) };
  assert.deepEqual(keysOf(run(), runs), ['INC-1']);
  assert.deepEqual(keysOf(run({ handedOver: true }), runs), ['INC-1']);
});

test('only finished runs before this one, on other issues, are seen before', () => {
  const runs = {
    'INC-1': { ...run({ ago: 5 }), phase: 'investigating' },
    'INC-2': { ...run({ ago: 5 }), phase: 'failed' },
    'INC-3': run({ ago: -5 }), // finished after this one
    'INC-9': run({ ago: 30 }), // this issue itself
    'INC-4': run({ ago: 5 }),
  };
  assert.deepEqual(keysOf(run(), runs), ['INC-4']);
});

test("the demo store's incidents are compared with each other only, and a sample or a lab drill has no memory", () => {
  const demo = (over) => run({ demo: true, ...over });
  const runs = { 'INC-1': run({ ago: 5 }), 'INC-2': demo({ ago: 6 }), 'INC-3': run({ kind: 'sample', ago: 7 }),
    'INC-4': run({ kind: 'drill', ago: 8 }), 'INC-5': run({ kind: 'upload', ago: 9 }) };
  assert.deepEqual(keysOf(run(), runs), ['INC-1', 'INC-5']);
  assert.deepEqual(keysOf(demo(), runs), ['INC-2']);
  assert.deepEqual(keysOf(run({ kind: 'sample' }), runs), []);
  assert.deepEqual(keysOf(run({ kind: 'drill' }), runs), []);
});

test('two demo incidents in the same hour read the same outage, so the second sees the first; an hour later, another outage', () => {
  const hour = Math.floor(NOW / 3_600_000) * 3600; // unix seconds, the top of the hour
  const { root } = demoTruth(hour + 60);
  assert.equal(demoTruth(hour + 3000).root, root);
  assert.notEqual(demoTruth(hour + 3600 + 60).root, root);
  const first = { 'INC-1': run({ demo: true, root, ago: 40 }) };
  assert.deepEqual(keysOf(run({ demo: true, root }), first), ['INC-1']);
  assert.deepEqual(keysOf(run({ demo: true, root: demoTruth(hour + 3600 + 60).root }), first), []);
});

// --- the panel's resolver: only issues the person can see, five at most -------------------------------------------

/** Jira's search as the person: it returns the issues of `visible`, with their summaries, of the keys asked for. */
function searching(visible) {
  const asked = [];
  jira = async (path, opts, as) => {
    const p = decodeURIComponent(String(path));
    if (!p.includes('/search/jql')) return ok({ key: 'INC-9', fields: { summary: 'Checkout is down' } });
    const keys = /key in \(([^)]*)\)/.exec(p)[1].split(',');
    asked.push({ keys, as });
    return ok({ issues: keys.filter((k) => k in visible).map((key) => ({ key, fields: { summary: ` ${visible[key]} ` } })) });
  };
  return asked;
}

beforeEach(() => {
  store.clear();
  jira = async () => ok({});
});

test("an earlier incident the person cannot see in Jira is not listed, and Jira is asked as them, about the matches only", async () => {
  store.set('run:INC-9', run());
  store.set('run:INC-1', run({ ago: 30, pirUrl: 'https://x.atlassian.net/wiki/p/1', fixCheck: { cleared: true } }));
  store.set('run:SEC-2', run({ ago: 20 }));
  store.set('run:INC-3', run({ root: 'payment', ago: 10 }));
  const asked = searching({ 'INC-1': 'Checkout memory leak', 'INC-3': 'Payments down' });

  const seen = await call('seenBefore');

  assert.deepEqual(asked, [{ keys: ['SEC-2', 'INC-1'], as: 'user' }]);
  assert.deepEqual(seen, { service: 'checkout', metric: 'memory', sameReading: true, more: 0, matches: [
    { issueKey: 'INC-1', summary: 'Checkout memory leak', at: NOW - 30 * MINUTE, service: 'checkout', answered: true, metric: 'memory',
      sameReading: true, fixHeld: true, review: 'https://x.atlassian.net/wiki/p/1' },
  ] });
});

test('at most five are listed, the same reading first, with how many more and whether each fix held', async () => {
  store.set('run:INC-9', run());
  const fixes = [{ cleared: true }, { cleared: false }, undefined];
  for (let i = 1; i <= 7; i += 1) {
    store.set(`run:INC-${i}`, run({ ago: i, metric: i === 1 ? 'cpu' : 'memory', ...(fixes[i % 3] ? { fixCheck: fixes[i % 3] } : {}) }));
  }
  searching(Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((i) => [`INC-${i}`, `Outage ${i}`])));

  const seen = await call('seenBefore');

  assert.deepEqual(seen.matches.map((m) => [m.issueKey, m.sameReading, m.fixHeld]),
    [['INC-2', true, null], ['INC-3', true, true], ['INC-4', true, false], ['INC-5', true, null], ['INC-6', true, true]]);
  assert.equal(seen.more, 2);
  assert.equal(seen.sameReading, false, 'INC-1 read abnormal in CPU, so the reading is not named for them all');
});

test('an earlier incident whose rollback did not stop the outage says where its fix check pointed next', async () => {
  store.set('run:INC-9', run());
  store.set('run:INC-1', run({ ago: 30, fixCheck: { cleared: false, service: 'checkout', next: { back: true, next: 'cache', explains: 2, of: 2 } } }));
  store.set('run:INC-2', run({ ago: 20, fixCheck: { cleared: false, service: 'checkout', next: { back: false, next: null } } }));
  store.set('run:INC-3', run({ ago: 10, fixCheck: { cleared: true } }));
  searching({ 'INC-1': 'One', 'INC-2': 'Two', 'INC-3': 'Three' });

  const seen = await call('seenBefore');

  assert.deepEqual(seen.matches.map((m) => [m.issueKey, m.fixHeld, m.pointedAt]),
    [['INC-3', true, undefined], ['INC-2', false, undefined], ['INC-1', false, 'cache']]);
  // a fix that another service's rollback brought did not hold for the root cause named: that service is where it pointed
  store.set('run:INC-3', run({ ago: 10, fixCheck: { cleared: true, service: 'cache', named: 'checkout', tried: ['checkout'] } }));
  assert.deepEqual((await call('seenBefore')).matches.map((m) => [m.issueKey, m.fixHeld, m.pointedAt])[0], ['INC-3', false, 'cache']);
  store.set('run:INC-3', run({ ago: 10, fixCheck: { cleared: true } }));
  assert.equal(seenLine(seen), "Seen before: checkout's memory, 3 earlier incidents: INC-3 (fix verified), INC-2 (fix did not clear it), "
    + 'INC-1 (fix did not clear it; its fix check said to look next at cache).');
  const doc = toPirAdf(run(), { key: 'INC-9', summary: 'Checkout is down' }, seen);
  assert.match(texts(doc), /INC-1, 2026-12-05 09:30 UTC: root cause checkout's memory\. Fix did not clear it; its fix check said to look next at cache\./);
});

test('nothing is seen before a run that has not finished, and storage and Jira are not asked', async () => {
  store.set('run:INC-9', { ...run(), phase: 'investigating' });
  store.set('run:INC-1', run({ ago: 30 }));
  const asked = searching({ 'INC-1': 'Earlier' });
  assert.deepEqual(await call('seenBefore'), { service: null, metric: null, sameReading: false, matches: [], more: 0 });
  assert.deepEqual(asked, []);
});

test("when Jira's search fails, Seen before is left out, and the failure is logged", async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  store.set('run:INC-9', run());
  store.set('run:INC-1', run({ ago: 30 }));
  jira = async () => ok({}, 500);
  assert.equal(await call('seenBefore'), null);
  assert.equal(logged.mock.calls[0].arguments[0], 'sherlog seen before failed');
});

// --- the post-incident review and Rovo -------------------------------------------------------------------------------

const texts = (node) => (node.text ?? '') + (node.content || []).map(texts).join('');
const SEEN = { service: 'checkout', metric: 'memory', sameReading: true, more: 2, matches: [
  { issueKey: 'INC-1', summary: 'Checkout memory leak', at: Date.UTC(2026, 11, 1, 9, 30), service: 'checkout', answered: true,
    metric: 'memory', sameReading: true, fixHeld: true, review: 'https://x.atlassian.net/wiki/p/1' },
  { issueKey: 'INC-2', summary: 'Slow checkout', at: Date.UTC(2026, 11, 2, 14, 5), service: 'checkout', answered: false,
    metric: 'latency_ms', sameReading: false, fixHeld: null, review: null },
] };

test("the review gains a Seen before section: each earlier incident by key, when, its cause, whether its fix held and its review", () => {
  const doc = toPirAdf(run(), { key: 'INC-9', summary: 'Checkout is down' }, SEEN);
  const at = doc.content.findIndex((n) => n.type === 'heading' && texts(n) === 'Seen before');
  assert.ok(at > 0);
  assert.equal(texts(doc.content[at + 1]), '4 earlier incidents on this site pointed at the same cause, checkout\'s memory. The 2 most alike, the same reading first:');
  assert.deepEqual(doc.content[at + 2].content.map(texts), [
    "INC-1, 2026-12-01 09:30 UTC: root cause checkout's memory. Fix verified. Its review",
    "INC-2, 2026-12-02 14:05 UTC: first suspect checkout's latency. Fix not checked.",
  ]);
  const review = doc.content[at + 2].content[0].content[0].content.at(-1);
  assert.deepEqual(review.marks, [{ type: 'link', attrs: { href: 'https://x.atlassian.net/wiki/p/1' } }]);
  assert.ok(!JSON.stringify(doc).includes('Checkout memory leak'), "another issue's summary is not copied into Confluence");
  const alone = toPirAdf(run(), { key: 'INC-9', summary: 'Checkout is down' }, { ...SEEN, matches: [], more: 0 });
  assert.ok(!alone.content.some((n) => texts(n) === 'Seen before'));
});

test('the review written from the panel lists the earlier incidents the writer can see', async () => {
  store.set('run:INC-9', run());
  store.set('run:INC-1', run({ ago: 30, fixCheck: { cleared: false } }));
  store.set('run:SEC-2', run({ ago: 20 }));
  const asked = searching({ 'INC-1': 'Checkout memory leak' });
  let page;
  const search = jira;
  jira = async (path, opts, as) => {
    if (String(path) === '/wiki/api/v2/pages') {
      page = JSON.parse(JSON.parse(opts.body).body.value);
      return ok({ id: '7', _links: { base: 'https://x.atlassian.net/wiki', webui: '/p/7' } });
    }
    return search(path, opts, as);
  };
  assert.deepEqual(await call('pir', { spaceId: '100' }), { url: 'https://x.atlassian.net/wiki/p/7' });
  assert.equal(asked[0].as, 'user');
  const words = texts(page);
  assert.match(words, /Seen before1 earlier incident on this site pointed at the same cause, checkout's memory\.INC-1, .* UTC: root cause checkout's memory\. Fix did not clear it\./);
  assert.ok(!words.includes('SEC-2'));
});

test("Rovo's verdict says in one line what was seen before; nothing when nothing was", async () => {
  assert.equal(seenLine(SEEN), "Seen before: checkout's memory, 4 earlier incidents: INC-1 (fix verified), INC-2 (fix not checked), and 2 more.");
  assert.equal(seenLine({ ...SEEN, matches: [], more: 0 }), null);
  assert.equal(seenLine(null), null);

  store.set('run:INC-9', run());
  store.set('run:INC-1', run({ ago: 30, fixCheck: { cleared: true } }));
  searching({ 'INC-1': 'Checkout memory leak' });
  const said = (await index.getVerdict({ issueKey: 'INC-9' })).split('\n');
  assert.ok(said.includes("Seen before: checkout's memory, 1 earlier incident: INC-1 (fix verified)."), said.join('\n'));
  store.delete('run:INC-1');
  assert.ok(!(await index.getVerdict({ issueKey: 'INC-9' })).includes('Seen before'));
});
