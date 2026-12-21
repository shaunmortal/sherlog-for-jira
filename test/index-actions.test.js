// The Rovo agent's actions and the post-incident review in src/index.js, with Forge's storage, queue, resolver and
// Jira and Confluence APIs replaced by small fakes (as in index.test.js): an action answers only about an issue the
// asking person can see, only from a stored run, and says plainly why when it cannot start or write something.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Filter, FilterConditions, Sort, entityStore, mypermissions, queryIn, route, setIn } from './forge-fakes.js';

const store = new Map();
const lacking = new Set(); // the Jira permissions on work items and projects the person asking does not hold
const pushed = [];
const defs = {};
let jira = async () => ({ ok: true, status: 200, json: async () => ({}) });
let sherlogFetch = async () => { throw new Error('no network in tests'); };
let queueDown = false;

mock.module('@forge/kvs', {
  namedExports: {
    kvs: {
      get: async (k) => store.get(k),
      set: setIn(store),
      delete: async (k) => { store.delete(k); },
      ...entityStore(store),
      getSecret: async () => undefined,
      query: queryIn(store),
    },
    WhereConditions: { beginsWith: (prefix) => ({ prefix }) },
    Filter,
    FilterConditions,
    Sort,
  },
});
mock.module('@forge/llm', { namedExports: { list: async () => null, chat: async () => { throw new Error('no model in tests'); } } });
mock.module('@forge/events', { namedExports: {
  Queue: class { async push(e) { if (queueDown) throw new Error('The queue is unavailable.'); pushed.push(e); } },
  InvocationError: class {},
  InvocationErrorCode: {},
} });
mock.module('@forge/resolver', {
  defaultExport: class { define(name, fn) { defs[name] = fn; } getDefinitions() { return defs; } },
});
mock.module('@forge/api', {
  defaultExport: {
    asUser: () => ({ requestJira: (p, o) => mypermissions(p, lacking) ?? jira(p, o, 'user'), requestConfluence: (p, o) => jira(p, o, 'user') }),
    asApp: () => ({ requestJira: (p, o) => jira(p, o, 'app') }),
  },
  namedExports: {
    fetch: (...a) => sherlogFetch(...a),
    route,
  },
});

const index = await import('../src/index.js');
const call = (name, payload = {}, issue = 'INC-1') => defs[name]({ payload, context: { cloudId: 'c1', extension: { issue: { key: issue } } } });
const ok = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
const DONE = { phase: 'done', kind: 'monitoring', requestId: 'R', updatedAt: 1,
  verdict: { answer: 'cache', causes: [{ service: 'cache', confidence: 0.9, verified: true, reason: 'its latency rose first' }],
    why_not: { checkout: 'it calls cache, so its latency_ms can come from cache' } } };
const HIDDEN = ['/issue/SEC-1?fields=summary', () => ok({}, 404)]; // an issue the asking person cannot see
const ACTIONS = ['getVerdict', 'whyNotService', 'startDrillAction', 'sampleAction', 'reviewAction', 'monitoringAction'];

/** Jira and Confluence answering by the first route whose piece of the path matches, else as an issue anyone can see.
    Everything asked is returned, in order. */
function answering(...routes) {
  const asked = [];
  jira = async (path, opts = {}, as) => {
    asked.push({ path: String(path), as, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null, headers: opts.headers });
    const hit = routes.find(([piece]) => String(path).includes(piece));
    return hit ? hit[1](opts) : ok({ fields: { summary: ' Checkout slow ' } });
  };
  return asked;
}

beforeEach(() => {
  store.clear(); lacking.clear(); pushed.length = 0; queueDown = false;
  jira = async () => ok({});
  sherlogFetch = async () => { throw new Error('no network in tests'); };
});

test('every Rovo action refuses an issue the asking person cannot see, or none at all, and gives nothing of its run away', async (t) => {
  t.mock.method(console, 'log', () => {});
  store.set('run:SEC-1', DONE);
  store.set('source', { url: 'https://prom.example.com', auto: true });
  const asked = answering(HIDDEN);
  for (const action of ACTIONS) {
    const said = await index[action]({ issueKey: 'SEC-1', service: 'checkout', space: 'ENG' }, { cloudId: 'c1' });
    assert.equal(said, "You can't see SEC-1 in Jira, or it doesn't exist.", action);
    assert.equal(await index[action]({}, { cloudId: 'c1' }), 'Open the incident in Jira, or give its issue key.', action);
  }
  assert.equal(asked.length, ACTIONS.length); // one question each, asked as them, and nothing else
  assert.ok(asked.every((a) => a.as === 'user' && a.path === '/rest/api/3/issue/SEC-1?fields=summary'));
  assert.equal(pushed.length, 0);
  assert.deepEqual(store.get('run:SEC-1'), DONE);
});

test('asked what Sherlog found, or why not a service, Rovo answers from the stored run only', async (t) => {
  t.mock.method(console, 'log', () => {});
  answering();
  assert.match(await index.getVerdict({ issueKey: 'INC-1' }), /^Sherlog has not investigated this issue yet/);
  store.set('run:INC-1', DONE);
  const found = await index.getVerdict({ context: { jira: { issueKey: 'INC-1' } } }); // the issue open in Rovo's chat
  assert.match(found, /Root cause: cache, very likely\. Plain code checked its evidence/);
  assert.match(found, /Why not checkout: it calls cache/);
  assert.equal(await index.whyNotService({ issueKey: 'INC-1', service: 'Checkout' }), 'Why not checkout: it calls cache, so its latency can come from cache');
  assert.match(await index.whyNotService({ issueKey: 'INC-1', service: 'cache' }), /^cache is Sherlog's answer, not a ruled-out suspect/);
  assert.equal(await index.whyNotService({ issueKey: 'INC-1', service: 'billing' }), "billing was not among Sherlog's suspects (cache), so nothing pointed at it.");
  store.set('run:INC-1', { phase: 'investigating', kind: 'monitoring', updatedAt: Date.now() });
  assert.match(await index.whyNotService({ issueKey: 'INC-1', service: 'cache' }), /still working on this issue \(investigating\)/);
});

test("Rovo starts a drill on a service and fault the lab offers, or a duel with Moriarty, and says when to ask again", async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(Math, 'random', () => 0.99); // the last of each list
  answering();
  sherlogFetch = async () => ok({ real: { enabled: true, services: ['payments', 'cart'] }, faults: { latency: {}, errors: {} } });
  const drill = await index.startDrillAction({ issueKey: 'INC-1', context: { cloudId: 'c7' } }); // the site, from Rovo's own context
  assert.match(drill, /^Started: breaking cart with errors on Sherlog's real system\..*comment on INC-1.*ask "What did Sherlog find\?" then\.$/);
  assert.deepEqual([pushed[0].body.cloudId, pushed[0].body.request], ['c7', { kind: 'drill', service: 'cart', fault: 'errors' }]);
  assert.equal(store.get('run:INC-1').by, 'rovo');
  assert.equal(await index.startDrillAction({ issueKey: 'INC-1' }, { cloudId: 'c1' }), 'Sherlog is already working on this issue.');
  assert.match(await index.startDrillAction({ issueKey: 'INC-2', moriarty: true }, { cloudId: 'c1' }), /^Started: Moriarty is choosing what to break/);
  assert.deepEqual(pushed.map((p) => p.body.request.kind), ['drill', 'moriarty']);
  sherlogFetch = async () => ok({ real: { enabled: false } }); // the lab is off: nothing to pick
  assert.equal(await index.startDrillAction({ issueKey: 'INC-3' }, { cloudId: 'c1' }), 'Pick a service and a fault for the drill.');
  assert.equal(pushed.length, 2);
});

test('Rovo starts the sample investigation once, and says why when it cannot start', async (t) => {
  t.mock.method(console, 'log', () => {});
  answering();
  const said = await index.sampleAction({ issueKey: 'INC-1' });
  assert.match(said, /^Started: Sherlog is investigating a recorded outage of an online shop.*reports to INC-1\./);
  assert.deepEqual([pushed[0].body.cloudId, pushed[0].body.request], ['rovo', { kind: 'sample' }]); // no site given: Rovo's own share
  assert.equal(await index.sampleAction({ issueKey: 'INC-1' }, { cloudId: 'c1' }), 'Sherlog is already working on this issue.');
  answering(['fields=issuetype,labels', () => ok({}, 500)]); // whether it is a real incident cannot be read: no demo on it
  assert.equal(await index.sampleAction({ issueKey: 'INC-2' }, { cloudId: 'c1' }), 'Jira answered 500 for INC-2.');
  assert.equal(pushed.length, 1);
});

test('Rovo investigates from monitoring only with a store connected, the last 10 minutes when no start is given', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {}); // the queue's refusal is logged
  answering();
  assert.match(await index.monitoringAction({ issueKey: 'INC-1' }, { cloudId: 'c1' }), /^Connect your monitoring first/);
  store.set('source', { url: 'https://prom.example.com', auto: true });
  const said = await index.monitoringAction({ issueKey: 'INC-1' }, { cloudId: 'c1' });
  assert.match(said, /^Started: Sherlog is reading the last 10 minutes from your monitoring and investigating them for INC-1\./);
  assert.ok(Math.abs(pushed[0].body.request.end - Date.now() / 1000) < 5);
  assert.equal(await index.monitoringAction({ issueKey: 'INC-1' }, { cloudId: 'c1' }), 'Sherlog is already working on this issue.');
  queueDown = true;
  // the queue's own words stay in the log; the person is told in plain ones, and the run is not left in the queue
  assert.equal(await index.monitoringAction({ issueKey: 'INC-2' }, { cloudId: 'c1' }), 'Sherlog could not start this investigation just now. Try again in a minute.');
  assert.equal(store.get('run:INC-2').phase, 'failed');
  assert.equal(pushed.length, 1);
});

// --- the post-incident review in Confluence -----------------------------------------------------------------------------

const SPACES = ['/wiki/api/v2/spaces', () => ok({ results: [{ id: 200, key: '~ada', name: 'Ada', type: 'personal' },
  { id: 100, key: 'ENG', name: 'Engineering', type: 'global' }] })];
const PAGE = ['/wiki/api/v2/pages', () => ok({ id: '555', _links: { base: 'https://x.atlassian.net/wiki', webui: '/spaces/ENG/pages/555' } })];
const PAGE_URL = 'https://x.atlassian.net/wiki/spaces/ENG/pages/555';
const NOT_IN_CONFLUENCE = 'Install Sherlog in Confluence on this site, and the review can be written there.';

test('the review picker lists the spaces the person can see, their own last, and says when Confluence is not there', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const asked = answering(SPACES);
  assert.deepEqual((await call('spaces')).spaces, [{ id: '100', key: 'ENG', name: 'Engineering' }, { id: '200', key: 'personal', name: 'Your personal space' }]);
  assert.equal(asked[0].as, 'user');
  for (const status of [401, 403, 404]) {
    answering(['/wiki/api/v2/spaces', () => ok({}, status)]);
    assert.deepEqual(await call('spaces'), { error: NOT_IN_CONFLUENCE });
  }
  answering(['/wiki/api/v2/spaces', () => ok({}, 500)]);
  assert.deepEqual(await call('spaces'), { error: 'Confluence answered 500.' });
  jira = async () => { throw new Error('the app is not installed in Confluence'); };
  assert.deepEqual(await call('spaces'), { error: NOT_IN_CONFLUENCE });
  assert.equal(logged.mock.calls.at(-1).arguments[0], 'sherlog spaces failed');
});

test('the review picker pages through Confluence for every space the person can see, up to a bound it names', async () => {
  // Confluence answers 250 spaces a page, with the next page's cursor in _links.next
  const page = (from, count, next) => ok({ results: Array.from({ length: count }, (_, i) => ({ id: from + i, key: `S${from + i}`, name: `Space ${from + i}`, type: 'global' })),
    _links: next ? { next: `/wiki/api/v2/spaces?cursor=${next}&limit=250&status=current` } : {} });
  const asked = answering(['/wiki/api/v2/spaces', () => {
    const cursor = new URLSearchParams(asked.at(-1).path.split('?')[1]).get('cursor');
    return cursor === null ? page(1, 250, 'b2') : page(251, 30);
  }]);
  const { spaces } = await call('spaces');
  assert.equal(spaces.length, 280);
  assert.deepEqual([spaces[0].key, spaces.at(-1).key], ['S1', 'S280']);
  assert.deepEqual(asked.map((a) => new URLSearchParams(a.path.split('?')[1]).get('cursor')), [null, 'b2']);
  assert.ok(asked.every((a) => a.path.includes('limit=250') && a.as === 'user' && a.headers.Accept === 'application/json'));

  // a site with more spaces than the bound: two pages read, the bound named, no more asked
  const busy = answering(['/wiki/api/v2/spaces', () => page(busy.length * 250, 250, `c${busy.length}`)]);
  assert.equal((await call('spaces')).spaces.length, 500);
  assert.equal(busy.length, 2);

  // an answer with no spaces in it and no next page: none, asked once
  const empty = answering(['/wiki/api/v2/spaces', () => ok({})]);
  assert.deepEqual(await call('spaces'), { spaces: [], last: null });
  assert.equal(empty.length, 1);

  // a page that fails after the first: said, as for the first
  const failing = answering(['/wiki/api/v2/spaces', () => (failing.length === 1 ? page(1, 250, 'b2') : ok({}, 500))]);
  assert.deepEqual(await call('spaces'), { error: 'Confluence answered 500.' });
});

test('the review is written once, as the person, from a finished run, and linked from the incident', async () => {
  assert.match((await call('pir', { spaceId: '100' })).error, /^Let Sherlog finish an investigation/);
  store.set('run:INC-1', { phase: 'investigating', kind: 'monitoring', updatedAt: Date.now() });
  assert.match((await call('pir', { spaceId: '100' })).error, /^Let Sherlog finish an investigation/);
  store.set('run:INC-1', DONE);
  assert.equal((await call('pir', { spaceId: 'ENG; drop' })).error, 'Pick a Confluence space.');
  const asked = answering(PAGE, ['/remotelink', () => ok({}, 201)]);
  assert.deepEqual(await call('pir', { spaceId: 100 }), { url: PAGE_URL });
  const page = asked.find((a) => a.path === '/wiki/api/v2/pages');
  assert.deepEqual([page.as, page.method, page.body.spaceId, page.body.status], ['user', 'POST', '100', 'current']);
  assert.match(page.body.title, /^Post-incident review: INC-1 Checkout slow \(\d{4}-\d\d-\d\d \d\d:\d\d UTC\)$/);
  assert.equal(page.body.body.representation, 'atlas_doc_format');
  assert.match(page.body.body.value, /Root cause: cache/);
  const link = asked.find((a) => a.path === '/rest/api/3/issue/INC-1/remotelink');
  assert.deepEqual(link.body, { globalId: 'sherlog-pir=555', object: { url: PAGE_URL, title: 'Post-incident review: INC-1' } });
  assert.equal(store.get('run:INC-1').pirUrl, PAGE_URL);
  const again = answering(PAGE);
  assert.deepEqual(await call('pir', { spaceId: '100' }), { url: PAGE_URL }); // asked again: the same page, nothing written
  assert.equal(again.length, 0);
});

test("the space this site's last review went to comes back with the spaces, so the picker can offer it first", async () => {
  answering(SPACES);
  assert.equal((await call('spaces')).last, null, 'no review written yet');
  store.set('run:INC-1', DONE);
  answering(PAGE);
  await call('pir', { spaceId: 200 });
  answering(SPACES);
  assert.deepEqual(await call('spaces'), { spaces: [{ id: '100', key: 'ENG', name: 'Engineering' }, { id: '200', key: 'personal', name: 'Your personal space' }],
    last: '200' });
  // a review Confluence refuses leaves the space offered as it was
  store.set('run:INC-2', DONE);
  answering(['/wiki/api/v2/pages', () => ok({}, 400)]);
  await call('pir', { spaceId: '100' }, 'INC-2');
  answering(SPACES);
  assert.equal((await call('spaces')).last, '200');
});

test('a review Confluence refuses is not recorded; one whose link Jira refuses still is', async (t) => {
  t.mock.method(console, 'error', () => {});
  store.set('run:INC-1', DONE);
  answering(['/wiki/api/v2/pages', () => ok({}, 400)]);
  assert.deepEqual(await call('pir', { spaceId: '100' }), { error: 'Confluence refused the page (400).' });
  jira = async () => { throw new Error('the app is not installed in Confluence'); };
  assert.deepEqual(await call('pir', { spaceId: '100' }), { error: NOT_IN_CONFLUENCE });
  assert.equal(store.get('run:INC-1').pirUrl, undefined);
  // the issue's summary cannot be read and the link is refused: the page is written all the same
  const asked = answering(PAGE, ['fields=summary', () => ok({}, 403)], ['/remotelink', () => ok({}, 403)]);
  assert.deepEqual(await call('pir', { spaceId: '100' }), { url: PAGE_URL });
  assert.match(asked.find((a) => a.path === '/wiki/api/v2/pages').body.title, /^Post-incident review: INC-1 {2}\(/);
  assert.equal(store.get('run:INC-1').pirUrl, PAGE_URL);
});

test('asked for the review, Rovo asks which space, then writes it there and gives the link', async (t) => {
  t.mock.method(console, 'log', () => {});
  store.set('run:INC-1', DONE);
  answering(SPACES, PAGE, ['/remotelink', () => ok({}, 201)]);
  assert.equal(await index.reviewAction({ issueKey: 'INC-1' }),
    'Which Confluence space should the review go in? The spaces you can use: Engineering (ENG), Your personal space.');
  assert.match(await index.reviewAction({ issueKey: 'INC-1', space: 'Marketing' }), /^Which Confluence space/); // never a guess
  assert.equal(store.get('run:INC-1').pirUrl, undefined);
  assert.equal(await index.reviewAction({ issueKey: 'INC-1', space: 'engineering' }),
    `The post-incident review for INC-1 is in Engineering: ${PAGE_URL} (linked from the issue).`);
  store.set('run:INC-2', { phase: 'queued', kind: 'sample', updatedAt: Date.now() });
  assert.match(await index.reviewAction({ issueKey: 'INC-2', space: 'my space' }), /^Let Sherlog finish an investigation/);
  answering(['/wiki/api/v2/spaces', () => ok({ results: [] })]);
  assert.match(await index.reviewAction({ issueKey: 'INC-1' }), /The spaces you can use: none\.$/);
  answering(['/wiki/api/v2/spaces', () => ok({}, 403)]);
  assert.equal(await index.reviewAction({ issueKey: 'INC-1' }), NOT_IN_CONFLUENCE);
});

test('every Rovo action that writes is refused to a person who can see the issue but not edit it; reading stays theirs', async (t) => {
  t.mock.method(console, 'log', () => {});
  store.set('run:INC-1', DONE);
  store.set('source', { url: 'https://prom.example.com', auto: true });
  sherlogFetch = async () => ok({ real: { enabled: true, services: ['cart'] }, faults: { errors: {} } });
  const asked = answering(SPACES, PAGE);
  lacking.add('EDIT_ISSUES INC-1');
  const refusal = 'Only people who can edit INC-1 in Jira can do this. Ask a Jira admin for the Edit work items permission.';
  for (const action of ['startDrillAction', 'sampleAction', 'reviewAction', 'monitoringAction']) {
    assert.equal(await index[action]({ issueKey: 'INC-1', space: 'ENG' }, { cloudId: 'c1' }), refusal, action);
  }
  assert.equal(pushed.length, 0);
  assert.deepEqual(store.get('run:INC-1'), DONE);
  // only whether they can see the issue was asked, as them: no space listed, no page written
  assert.ok(asked.every((a) => a.as === 'user' && a.method === 'GET' && a.path === '/rest/api/3/issue/INC-1?fields=summary'));
  assert.match(await index.getVerdict({ issueKey: 'INC-1' }), /Root cause: cache/);
  assert.match(await index.whyNotService({ issueKey: 'INC-1', service: 'checkout' }), /^Why not checkout/);
  assert.match(await index.sampleAction({ issueKey: 'INC-2' }, { cloudId: 'c1' }), /^Started/); // an issue they can edit
});
