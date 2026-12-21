// The fix check for an incident investigated from an attached file (a store Atlassian cannot reach, pushed by
// scripts/push-incident.mjs): the 10 minutes after the rollback, attached as an after-window, are judged as the
// store fix check judges two reads of a store, and kept and said in the same words. Forge's storage, queue and Jira
// API are small fakes (as in index.test.js); the store is the recorded outage of test/store-fakes.js.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Filter, FilterConditions, Sort, entityStore, mypermissions, route, setIn } from './forge-fakes.js';
import { DEMO as RECORDED, QUERIES, answering as modelNaming } from './store-fakes.js';
import { afterWindow } from '../src/auto.js';
import { readStore, verifyFileFix, verifyStoreFix } from '../src/run.js';

const store = new Map();
const pushed = [];
let jira = async () => ({ ok: true, status: 200, json: async () => ({}) });
let storeFetch = async () => { throw new Error('no network in tests'); };
let llm = async () => { throw new Error('no model in tests'); };

mock.module('@forge/kvs', { namedExports: { kvs: { get: async (k) => store.get(k), set: setIn(store), delete: async (k) => { store.delete(k); },
  ...entityStore(store), getSecret: async () => null },
  WhereConditions: {}, Filter, FilterConditions, Sort } });
mock.module('@forge/llm', { namedExports: { list: async () => null, chat: (...a) => llm(...a) } });
mock.module('@forge/events', { namedExports: {
  Queue: class { async push(e) { pushed.push(e); } },
  InvocationError: class {},
  InvocationErrorCode: {},
} });
mock.module('@forge/resolver', { defaultExport: class { define(name, fn) { this[name] = fn; } getDefinitions() { return this; } } });
mock.module('@forge/api', {
  defaultExport: {
    asUser: () => ({ requestJira: (p, o) => mypermissions(p, new Set()) ?? jira(p, o, 'user') }),
    asApp: () => ({ requestJira: (p, o) => jira(p, o, 'app') }),
  },
  namedExports: { fetch: (...a) => storeFetch(...a), route },
});

const index = await import('../src/index.js');
const call = (name, issue) => index.handler[name]({ payload: {}, context: { cloudId: 'c1', extension: { issue: { key: issue } } } });
const ok = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
const quiet = (t) => { t.mock.method(console, 'error', () => {}); t.mock.method(console, 'log', () => {}); };

const END = RECORDED.end; // the incident's 10 minutes end here: email failing, the alarm firing at tick 87
const NOW = END + 3600; // the rollback was done before this
const STORE = { url: 'https://prom.example.com', config: { queries: QUERIES } };
const ISSUES = { 10004: 'INC-4', 10005: 'INC-5', 10006: 'INC-6', 10007: 'INC-7', 10008: 'INC-8', 10009: 'INC-9' };
const idOf = (key) => Object.keys(ISSUES).find((id) => ISSUES[id] === key);

/** The team's store: the recorded outage for the incident's 10 minutes; any later 10, every reading back at its
    healthy level when `cleared`, else still where the outage left it. `cleared` SYMPTOMS: back at its healthy level
    but cache's memory, at twice it (a cache warm-up). As Prometheus answers query_range. */
const SYMPTOMS = 'symptoms';
const answerOf = (cleared) => (url) => {
  const params = new URL(url).searchParams;
  const answer = RECORDED.answers[params.get('query')];
  const start = Number(params.get('start'));
  if (start < END) return answer;
  const warm = (r) => cleared === SYMPTOMS && params.get('query') === QUERIES.memory_mb && r.metric.service === 'cache';
  const healthy = (values) => values.slice(0, 60).reduce((sum, [, v]) => sum + Number(v), 0) / 60;
  const level = (r) => (warm(r) ? 2 * healthy(r.values) : cleared ? healthy(r.values) : r.values.at(-1)[1]);
  return { ...answer, data: { ...answer.data, result: answer.data.result.map((r) => ({ ...r,
    values: Array.from({ length: 123 }, (_, i) => [start + 5 * i, String(level(r))]) })) } };
};

/** Jira: attachments served by id, issues found by id, the rollback request filed as INC-5, and every comment,
    verdict property and other write kept. */
function jiraOf(attachments) {
  const seen = { comments: [], properties: [], writes: [] };
  jira = async (path, opts = {}, as) => {
    const p = String(path);
    const method = opts.method || 'GET';
    if (method !== 'GET') seen.writes.push(`${method} ${p}`);
    const content = /\/attachment\/content\/(\d+)/.exec(p);
    if (content) return content[1] in attachments ? ok(attachments[content[1]]) : ok({ errorMessages: ['Not found'] }, 404);
    const byId = /^\/rest\/api\/3\/issue\/(\d+)\?fields=summary$/.exec(p);
    if (byId) return ok({ id: byId[1], key: ISSUES[byId[1]], fields: { summary: 'Checkout errors' } });
    if (p.endsWith('fields=summary,project')) return ok({ fields: { summary: 'Checkout errors', project: { key: 'INC' } } });
    if (p.includes('/createmeta/')) return ok({ issueTypes: [{ id: '2', name: 'Task', subtask: false }] });
    if (p === '/rest/api/3/issue' && method === 'POST') return ok({ key: 'INC-5' }, 201);
    if (p.endsWith('/comment') && method === 'POST') {
      const body = JSON.parse(opts.body);
      seen.comments.push({ on: p.split('/')[5], as, text: body.body.content[0].content[0].text, internal: body.properties[0].value.internal });
    }
    if (p.includes('/properties/sherlog.verdict')) seen.properties.push(JSON.parse(opts.body));
    return ok({}, 201);
  };
  return seen;
}

/** Jira's avi:jira:created:attachment for a file attached to `key`. */
const attached = (id, key, fileName = `sherlog-after-${id}.json`) => ({ attachment: { id, issueId: Number(idOf(key)), fileName, size: 90_000 } });
const SITE = { installContext: 'ari:cloud:jira::site/c1' };

beforeEach(() => {
  store.clear(); pushed.length = 0;
  storeFetch = async () => { throw new Error('no network in tests'); };
  llm = async () => { throw new Error('no model in tests'); };
});

/** The whole path of a pushed incident: its 10 minutes attached to INC-4 and investigated, the rollback requested
    (filed as INC-5), and the 10 minutes after the rollback attached to `attachTo`. The run, and what Jira was told. */
async function fileFlow(t, cleared, attachTo = 'INC-4') {
  const get = async (url) => answerOf(cleared)(url);
  const before = await readStore(STORE, END, get);
  const after = afterWindow(await readStore(STORE, NOW, get), 'INC-4');
  const seen = jiraOf({ 901: before, 902: after });
  await index.onAttachmentEvent(attached(901, 'INC-4', 'sherlog-incident-20261205T093000Z.json'), SITE);
  llm = modelNaming('email', 'error_rate');
  await index.runJob(pushed[0]);
  const investigated = store.get('run:INC-4');
  assert.deepEqual([investigated.kind, investigated.phase, investigated.verdict.answer, investigated.attachmentId], ['upload', 'done', 'email', '901']);
  assert.equal((await call('rollback', 'INC-4')).key, 'INC-5');
  const comments = seen.comments.length;
  await index.onAttachmentEvent(attached(902, attachTo), SITE);
  assert.equal(pushed.length, 1, 'an after-window starts no investigation');
  return { run: store.get('run:INC-4'), said: seen.comments.slice(comments), proof: seen.properties.at(-1).proof, before, after };
}

/** The store fix check on the same readings: INC-6 investigated from monitoring with the same answer and charted
    reading, its rollback request INC-7, checked at NOW. */
async function storeFlow(t, cleared, investigated) {
  const seen = jiraOf({});
  store.set('source', { ...STORE, auto: false, demo: false });
  storeFetch = async (url) => ok(answerOf(cleared)(url));
  const { attachmentId, ...same } = investigated;
  store.set('run:INC-6', { ...same, kind: 'monitoring', end: END, rollbackKey: 'INC-7', fixCheck: undefined });
  const clock = t.mock.method(Date, 'now', () => NOW * 1000);
  await call('verifyFix', 'INC-6');
  clock.mock.restore();
  return { run: store.get('run:INC-6'), said: seen.comments, proof: seen.properties.at(-1).proof };
}

const withoutMethod = ({ at, method, ...rest }) => rest;

test('the 10 minutes after the rollback, attached to a pushed incident, verify the fix as the store check would on the same readings', async (t) => {
  quiet(t);
  const file = await fileFlow(t, true);
  const fromStore = await storeFlow(t, true, file.run);

  assert.equal(file.run.fixCheck.cleared, true);
  assert.equal(file.run.fixCheck.method, 'upload');
  assert.equal(fromStore.run.fixCheck.method, 'monitoring');
  assert.deepEqual(withoutMethod(file.run.fixCheck), withoutMethod(fromStore.run.fixCheck));
  assert.deepEqual(file.said.map((c) => [c.on, c.as, c.internal]), [['INC-4', 'app', true], ['INC-5', 'app', true]]);
  assert.deepEqual(file.said.map((c) => c.text), fromStore.said.map((c) => c.text));
  // then the readings written down when the rollback was requested, each against its limit now. "Written", not
  // "Signed": this file's storage fake keeps no record, so no entry holds the list, and the words do not say one does
  assert.equal(file.said[0].text, 'After the team rolled back email, every reading is back to normal: the fix worked.'
    + ' Written before the rollback: 2 readings had to come back under their limits, and 2 of 2 did (email error rate is 0.125%, limit 3.13%; '
    + 'checkout error rate is 1.33%, limit 6.54%).');
  assert.deepEqual(file.run.fixCheck.expected.map((r) => [r.service, r.metric, r.back]), [['email', 'error_rate', true], ['checkout', 'error_rate', true]]);
  assert.equal('expectedEntry' in file.run || 'expectedEntry' in file.run.fixCheck, false);
  assert.deepEqual([file.proof, fromStore.proof], ['fix_verified', 'fix_verified']);
  assert.deepEqual(file.run.reading, fromStore.run.reading, "the charted reading's outline after the rollback, the same");
  assert.equal(file.run.reading.after.length, 24);
  // the resolve gate lets it through, as it lets through any incident investigated from a file
  assert.deepEqual(await index.fixGate({ issue: { key: 'INC-4' } }), { result: true });
});

test('the 10 minutes after a rollback that did not stop the outage say the fix did not clear it, as the store check would; attached to the rollback request', async (t) => {
  quiet(t);
  const file = await fileFlow(t, false, 'INC-5');
  const fromStore = await storeFlow(t, false, file.run);

  assert.equal(file.run.fixCheck.cleared, false);
  assert.ok(file.run.fixCheck.stillAbnormal.length > 0);
  assert.deepEqual(withoutMethod(file.run.fixCheck), withoutMethod(fromStore.run.fixCheck));
  assert.deepEqual(file.said.map((c) => c.on), ['INC-4', 'INC-5']);
  assert.deepEqual(file.said.map((c) => c.text), fromStore.said.map((c) => c.text));
  // email, the cause, was rolled back and is still failing: no other service is named
  assert.equal(file.said[0].text, 'After the team rolled back email, still abnormal: checkout error rate, email error rate. The fix did not clear it. '
    + 'Written before the rollback: 2 readings had to come back under their limits, and 0 of 2 did (email error rate is 35%, limit 3.13%; '
    + 'checkout error rate is 27.5%, limit 6.54%). What the rollback showed: email is still abnormal, and nothing it calls is slow or failing. '
    + 'Check that the rollback took effect; if it did, the fault is not in what was rolled back.');
  assert.deepEqual(file.run.fixCheck.next, { back: false, next: null });
  assert.deepEqual([file.proof, fromStore.proof], ['fix_failed', 'fix_failed']);
  assert.deepEqual(file.run.reading, fromStore.run.reading);
});

test("after a rollback that stopped the outage's symptoms, with cache's memory still up, both checks say so and verify nothing", async (t) => {
  quiet(t);
  const file = await fileFlow(t, SYMPTOMS);
  const fromStore = await storeFlow(t, SYMPTOMS, file.run);

  assert.deepEqual(withoutMethod(file.run.fixCheck), withoutMethod(fromStore.run.fixCheck));
  assert.deepEqual([file.run.fixCheck.cleared, file.run.fixCheck.partly, file.run.fixCheck.stillAbnormal], [false, true, ['cache memory']]);
  const said = "After the team rolled back email, the outage's symptoms stopped and email is back to normal: no latency or "
    + 'error rate is abnormal. Still abnormal elsewhere: cache memory. Check those before resolving. Written before the rollback: 2 readings had to '
    + 'come back under their limits, and 2 of 2 did (email error rate is 0.125%, limit 3.13%; checkout error rate is 1.33%, limit 6.54%).';
  assert.deepEqual(file.said.map((c) => [c.on, c.text]), [['INC-4', said], ['INC-5', said]]);
  assert.deepEqual(fromStore.said.map((c) => [c.on, c.text]), [['INC-6', said], ['INC-7', said]]);
  assert.deepEqual([file.proof, fromStore.proof], ['symptoms_stopped', 'symptoms_stopped']);
  // not a verified fix: the resolve gate still holds the incident investigated from monitoring
  assert.equal((await index.fixGate({ issue: { key: 'INC-6' } })).result, false);
});

test('verifyFileFix on the two files is verifyStoreFix on two reads of the store, but for the source it names', async () => {
  for (const cleared of [true, false, SYMPTOMS]) {
    const get = async (url) => answerOf(cleared)(url);
    const reading = { service: 'email', metric: 'error_rate', normal: 0.00125, before: Array(24).fill(0.3) };
    const fromStore = await verifyStoreFix(STORE, END, NOW, get, 0, reading, 'email');
    const fromFiles = verifyFileFix(await readStore(STORE, END, get), await readStore(STORE, NOW, get), reading, 'email');
    assert.deepEqual(fromFiles, { ...fromStore, method: 'upload' });
    assert.deepEqual([fromFiles.cleared, fromFiles.partly], [cleared === true, cleared === SYMPTOMS || undefined]);
  }
  // no healthy baseline: refused in the same words
  const flat = await readStore(STORE, NOW, async (url) => answerOf(true)(url));
  assert.throws(() => verifyFileFix(flat, flat), /no healthy baseline to judge the fix by/);
});

// --- what is refused: said where the file was attached, and nothing else written ------------------------------------

const READING = { service: 'email', metric: 'error_rate', normal: 0.00125, before: Array(24).fill(0.3) };
const FILE_RUN = { phase: 'done', kind: 'upload', requestId: 'R', updatedAt: 1, attachmentId: '901', rollbackKey: 'INC-5',
  verdict: { answer: 'email', causes: [{ service: 'email', confidence: 0.9, verified: true }] }, reading: READING };

test('an after-window that cannot be checked is refused in words on the work item it is on, and nothing is kept', async (t) => {
  quiet(t);
  const get = async (url) => answerOf(true)(url);
  const before = await readStore(STORE, END, get);
  const after = afterWindow(await readStore(STORE, NOW, get), 'INC-4');
  const cases = [
    ['no investigation', null, afterWindow(after, 'INC-8'), 'INC-8', 'INC-8 has no Sherlog investigation, so there is no fix to check.'],
    ['no rollback requested yet', { ...FILE_RUN, rollbackKey: undefined }, after, 'INC-4', 'Request the rollback first, then check the fix once it is done.'],
    ['a fix already verified', { ...FILE_RUN, fixCheck: { cleared: true, service: 'email', method: 'upload', stillAbnormal: [] } }, after, 'INC-5',
      'The fix of INC-4 is already verified.'],
    ['a window that is not after', FILE_RUN, { ...after, window: 'before' }, 'INC-4', '"window" must be "after", for the 10 minutes after the rollback; '
      + "the incident's own 10 minutes leave it out."],
    ['no incident named', FILE_RUN, { ...after, incident: 'inc-4' }, 'INC-4', '"incident" must be the key of the incident these 10 minutes come after, such as OPS-42.'],
    ['readings the app refuses', FILE_RUN, { ...after, tick_seconds: 10 }, 'INC-4', 'The telemetry was refused: tick_seconds must be 5'],
    ['a second before-window', FILE_RUN, afterWindow(before, 'INC-4'), 'INC-4', "This file holds the incident's own 10 minutes again, not the 10 minutes after the rollback."],
    ['another work item', FILE_RUN, after, 'INC-9', 'These 10 minutes are for INC-4: attach them there, or to its rollback request.'],
    ['an incident investigated from monitoring', { ...FILE_RUN, kind: 'monitoring', end: END }, after, 'INC-4', 'INC-4 was not investigated from an attached '
      + 'file, so its fix is not checked from one. One investigated from your monitoring is checked with Verify the fix in the Sherlog panel.'],
    ['a run from before the fix check from a file', { ...FILE_RUN, attachmentId: undefined }, after, 'INC-4', 'This run is older than the fix check from '
      + "a file. Attach the incident's 10 minutes again to investigate them, request the rollback, then attach the 10 minutes after it."],
    ["the incident's own file gone", { ...FILE_RUN, attachmentId: '900' }, after, 'INC-4', 'Could not read the attachment (Jira answered 404).'],
  ];
  for (const [what, run, doc, on, said] of cases) {
    store.clear();
    if (run) store.set('run:INC-4', run);
    const kept = structuredClone([...store]);
    const seen = jiraOf({ 901: before, 902: doc });
    await index.onAttachmentEvent(attached(902, on), SITE);
    assert.deepEqual([...store], kept, `${what}: nothing kept`);
    assert.deepEqual(seen.writes, [`POST /rest/api/3/issue/${on}/comment`], `${what}: only the refusal is said`);
    assert.deepEqual(seen.comments, [{ on, as: 'app', internal: true, text: `Sherlog could not check the fix from sherlog-after-902.json: ${said}` }], what);
    assert.equal(pushed.length, 0, `${what}: no investigation started`);
  }
});

test('the same attachment event delivered again checks the fix once', async (t) => {
  quiet(t);
  const get = async (url) => answerOf(true)(url);
  store.set('run:INC-4', FILE_RUN);
  const seen = jiraOf({ 901: await readStore(STORE, END, get), 902: afterWindow(await readStore(STORE, NOW, get), 'INC-4') });
  await Promise.all([index.onAttachmentEvent(attached(902, 'INC-4'), SITE), index.onAttachmentEvent(attached(902, 'INC-4'), SITE)]);
  await index.onAttachmentEvent(attached(902, 'INC-4'), SITE);
  assert.deepEqual(seen.comments.map((c) => c.on), ['INC-4', 'INC-5']);
  assert.equal(seen.properties.length, 1);
  assert.equal(store.get('run:INC-4').fixCheck.cleared, true);
});

test('moving the rollback request of a pushed incident to done leaves the check to the file after it: nothing said, nothing kept', async (t) => {
  quiet(t);
  store.set('run:INC-4', FILE_RUN);
  store.set('rollback:INC-5', { issueKey: 'INC-4' });
  const kept = structuredClone([...store]);
  const seen = jiraOf({});
  const done = { id: '10002', name: 'Done', statusCategory: { id: 3, key: 'done' } };
  await index.onIssueUpdated({ issue: { id: '10005', key: 'INC-5', fields: { summary: 'Roll back email: root cause of INC-4 (Sherlog)', status: done } },
    changelog: { id: '1', items: [{ field: 'status', fieldId: 'status', from: '10001', to: '10002' }] }, associatedStatuses: [done] }, SITE);
  assert.deepEqual([...store], kept);
  assert.deepEqual(seen.writes, []);
});

test('a fix check from a file never throws: storage refusing the result, or Jira refusing the refusal, is logged', async (t) => {
  quiet(t);
  const get = async (url) => answerOf(true)(url);
  store.set('run:INC-4', FILE_RUN);
  const seen = jiraOf({ 901: await readStore(STORE, END, get), 902: afterWindow(await readStore(STORE, NOW, get), 'INC-4') });
  const keep = store.set.bind(store);
  const refusing = t.mock.method(store, 'set', (k, v) => { if (k === 'run:INC-4') throw new Error('storage unavailable'); return keep(k, v); });
  assert.equal(await index.onAttachmentEvent(attached(902, 'INC-4'), SITE), undefined);
  refusing.mock.restore();
  assert.equal(store.get('run:INC-4').fixCheck, undefined);
  assert.deepEqual(seen.comments.map((c) => c.text), ['Sherlog could not check the fix from sherlog-after-902.json: The fix could not be checked.']);
  // nothing was kept, so the file is not claimed: the same event delivered again checks the fix
  assert.equal(store.has('after-file:902'), false);
  await index.onAttachmentEvent(attached(902, 'INC-4'), SITE);
  assert.equal(store.get('run:INC-4').fixCheck.cleared, true);
  assert.deepEqual(seen.comments.slice(1).map((c) => c.on), ['INC-4', 'INC-5']);
  // a new run started while the fix was checked: nothing kept, the file let go
  store.delete('after-file:902');
  store.set('run:INC-4', FILE_RUN);
  let reads = 0;
  const reading = t.mock.method(store, 'get', (k) => (k === 'run:INC-4' && ++reads > 1 ? { ...FILE_RUN, requestId: 'R2' } : Map.prototype.get.call(store, k)));
  await index.onAttachmentEvent(attached(902, 'INC-4'), SITE);
  reading.mock.restore();
  assert.match(seen.comments.at(-1).text, /: A new run started while the fix was checked\. Check again when it is done\.$/);
  assert.equal(store.get('run:INC-4').fixCheck, undefined);
  assert.equal(store.has('after-file:902'), false);
  const answer = jira;
  jira = async (p, o, as) => (String(p).endsWith('/comment') ? ok({}, 403) : answer(p, o, as)); // Jira refuses every comment
  store.delete('run:INC-4');
  assert.equal(await index.onAttachmentEvent(attached(902, 'INC-4'), SITE), undefined);
  assert.match(String(console.error.mock.calls.at(-1).arguments[0]), /sherlog fix refusal not said/);
});
