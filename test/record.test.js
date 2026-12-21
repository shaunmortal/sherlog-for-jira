// The incident record (src/record.js) through src/index.js, with Forge's storage, secrets, queue, resolver and Jira
// the small fakes of test/forge-fakes.js: the loop on a demo incident writes one signed, hash-chained entry per
// decisive step; the site's key is made once and kept as a Forge secret; appends at the same moment never share a
// number; the record is bounded; "Check the record" names the entry a change to storage broke; the export attached to
// the incident checks out with scripts/verify-record.mjs and the public key alone, and the review shows the record.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Filter, FilterConditions, Sort, entityStore, mypermissions, queryIn, route, setIn } from './forge-fakes.js';
import { DEMO } from './store-fakes.js';
import { readFileSync } from 'node:fs';
import { GENESIS, canonical, fingerprintOf, hashOf } from '../src/record-chain.js';
import { entryLine } from '../src/record-words.js';

const store = new Map();
const secrets = new Map();
const pushed = [];
const defs = {};
const lacking = new Set();
const conflicts = [];
let jira = async () => ok({});
let llm = async () => { throw new Error('no model in tests'); };
let batchFails = false;
const entities = entityStore(store, conflicts);

mock.module('@forge/kvs', { namedExports: {
  kvs: { get: async (k) => structuredClone(store.get(k)), set: setIn(store), delete: async (k) => { store.delete(k); }, ...entities,
    batchGet: async (items) => (batchFails ? { successfulKeys: [], failedKeys: items.map(({ key }) => ({ key, error: { code: 'X', message: 'down' } })) }
      : entities.batchGet(items)),
    getSecret: async (k) => secrets.get(k), setSecret: setIn(secrets), deleteSecret: async (k) => { secrets.delete(k); }, query: queryIn(store) },
  WhereConditions: { beginsWith: (prefix) => ({ prefix }) }, Filter, FilterConditions, Sort,
} });
mock.module('@forge/llm', { namedExports: { list: async () => null, chat: (...a) => llm(...a) } });
mock.module('@forge/events', { namedExports: { Queue: class { async push(e) { pushed.push(e); } },
  InvocationError: class {}, InvocationErrorCode: {} } });
mock.module('@forge/resolver', { defaultExport: class { define(name, fn) { defs[name] = fn; } getDefinitions() { return defs; } } });
mock.module('@forge/api', {
  defaultExport: {
    asUser: () => ({ requestJira: (p, o) => mypermissions(p, lacking) ?? jira(p, o, 'user'), requestConfluence: (p, o) => jira(p, o, 'user'),
      requestTeamworkGraph: async () => ok({ data: {} }) }),
    asApp: () => ({ requestJira: (p, o) => jira(p, o, 'app') }),
  },
  namedExports: { route, fetch: async () => { throw new Error('no network in tests'); } },
});

const index = await import('../src/index.js');
const { kvs } = await import('@forge/kvs');
const record = await import('../src/record.js');
const { HEADS, MAX_ENTRIES, MAX_ENTRY_BYTES, PUBLIC_KEY, SIGNING_KEY, append, entryKey } = record;
const ok = (body, status = 200) => ({ ok: status < 400, status, json: async () => structuredClone(body), text: async () => JSON.stringify(body) });
const call = (name, payload = {}, issue = 'OPS-2') => defs[name]({ payload, context: { cloudId: 'c1', extension: { issue: { key: issue } } } });
const entriesOf = (issue) => Array.from({ length: store.get(`${HEADS}/${issue}`)?.seq ?? 0 }, (_, i) => store.get(entryKey(issue, i + 1)));
const SCRIPT = new URL('../scripts/verify-record.mjs', import.meta.url).pathname;
const verifyScript = (...args) => spawnSync(process.execPath, ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', SCRIPT, ...args], { encoding: 'utf8' });
const quiet = (t) => t.mock.method(console, 'error', () => {});

beforeEach(() => {
  store.clear(); secrets.clear(); pushed.length = 0; lacking.clear(); conflicts.length = 0;
  batchFails = false;
  jira = async () => ok({});
  llm = async () => { throw new Error('no model in tests'); };
});

/** Jira, Confluence and the model for one demo incident's loop: the model names email (the demo store's outage at
    DEMO.end), the rollback request is filed as OPS-3, the review is written in space 98305, and every attachment,
    comment and page is noted in `sent`. */
function demoLoop(sent = { attachments: [], pages: [] }) {
  const script = [
    [{ id: 'a', type: 'function', function: { name: 'get_metric', arguments: '{"service":"email","metric":"error_rate"}' } }],
    [{ id: 'b', type: 'function', function: { name: 'submit_ranking', arguments: JSON.stringify({ causes: [{ service: 'email', fault_type: 'errors', reason: 'r', confidence: 0.9, evidence: ['c1'] }], ticket_note: 'n', customer_update: 'u' }) } }],
  ];
  llm = async () => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: script.shift() } }] });
  jira = async (path, opts = {}, as = 'app') => {
    const p = String(path);
    if (p.includes('fields=issuetype,labels')) return ok({ fields: { issuetype: { name: 'Task' }, labels: [] } });
    if (p.includes('fields=attachment')) return ok({ fields: { attachment: [{ id: '10001', filename: 'outage.json', size: 2 }] } });
    if (p.includes('fields=summary,project')) return ok({ fields: { summary: 'Checkout is failing', project: { key: 'OPS' } } });
    if (p.includes('fields=summary')) return ok({ fields: { summary: 'Checkout is failing' } });
    if (p.includes('createmeta')) return ok({ issueTypes: [{ id: '2', name: 'Task' }] });
    if (p.endsWith('/rest/api/3/issue') && opts.method === 'POST') return ok({ key: 'OPS-3' }, 201);
    if (p.endsWith('/attachments')) {
      sent.attachments.push({ as, path: p, ...opts });
      return ok([{ id: '10100' }]);
    }
    if (p === '/wiki/api/v2/pages') {
      sent.pages.push(JSON.parse(opts.body));
      return ok({ id: '777', _links: { base: 'https://acme.atlassian.net/wiki', webui: '/spaces/OPS/pages/777' } });
    }
    return ok({}, 201);
  };
  return sent;
}

/** Start an investigation from the panel, then run its job as the queue would, on the demo store at DEMO.end. */
async function investigate(issue) {
  assert.equal((await call('start', { kind: 'monitoring', demoStore: true }, issue)).phase, 'queued');
  const { body } = pushed.at(-1);
  await index.runJob({ body: { ...body, request: { ...body.request, end: DEMO.end } } });
  assert.equal(store.get(`run:${issue}`).phase, 'done', store.get(`run:${issue}`).error);
}

/** The JSON document in a multipart form as Jira's attachments endpoint reads it. */
const attachedDoc = (sent) => JSON.parse(sent.body.split('\r\n\r\n')[1].split('\r\n--')[0]);

// --- the loop, step by step ------------------------------------------------------------------------------------

test('the rollback request names the change the store saw, whatever its kind: here a Helm release revision', async () => {
  demoLoop();
  await investigate('OPS-2');
  const run = store.get('run:OPS-2');
  store.set('run:OPS-2', { ...run, deploy: { kind: 'helm', release: 'email', revision: 7, namespace: 'shop', at: DEMO.end - 300 } });
  assert.equal((await call('rollback')).key, 'OPS-3');
  const entry = entriesOf('OPS-2').find((e) => e.type === 'rollback-requested');
  assert.deepEqual(entry.data.deploy, { replicaset: null, namespace: 'shop', at: DEMO.end - 300, kind: 'helm', release: 'email', revision: 7 });
});

test('each decisive step of a demo incident is an entry: started, the verdict, the rollback request, the fix check', async () => {
  demoLoop();
  await investigate('OPS-2');
  const run = store.get('run:OPS-2');
  assert.equal((await call('rollback')).key, 'OPS-3');
  assert.equal((await call('verifyFix')).fixCheck.cleared, true);
  const entries = entriesOf('OPS-2');
  assert.deepEqual(entries.map((e) => [e.seq, e.type]), [[1, 'investigation-started'], [2, 'verdict'], [3, 'rollback-requested'], [4, 'fix-check']]);
  assert.deepEqual(entries[0].data, { kind: 'monitoring', by: 'person', requestId: run.requestId });
  assert.deepEqual(entries[1].data, { requestId: run.requestId, kind: 'monitoring', answer: 'email', band: 'very likely', cited: ['c1'],
    checks: [{ check: 'Evidence checked by code', passed: true }, { check: 'Explains both abnormal services', passed: true }] });
  // the request's entry holds what fixed will look like, signed before the rollback: each reading abnormal then, its limit
  const { expects, ...requested } = entries[2].data;
  assert.deepEqual(requested, { requestId: run.requestId, change: 'OPS-3', workType: 'Task', service: 'email',
    deploy: { replicaset: 'email-xljqzn26qq', namespace: 'shop', at: DEMO.end - 410 } });
  assert.deepEqual(expects.map((r) => [r.service, r.metric, r.limit > r.healthy && r.now > r.limit]), [['email', 'error_rate', true], ['checkout', 'error_rate', true]]);
  assert.deepEqual(store.get('run:OPS-2').expected, expects, 'kept on the run as it was signed');
  assert.equal(store.get('run:OPS-2').expectedEntry, entries[2].seq, 'with the number of the entry that holds it');
  const fix = entries[3].data;
  // and the fix check's entry says how many of them came back
  assert.deepEqual({ ...fix, read: undefined }, { requestId: run.requestId, result: 'cleared', service: 'email', method: 'replay',
    stillAbnormal: [], auto: null, read: undefined, held: { back: 2, of: 2 } });
  assert.deepEqual(store.get('run:OPS-2').fixCheck.expected.map((r) => [r.service, r.limit, r.back]), expects.map((r) => [r.service, r.limit, true]));
  assert.equal(store.get('run:OPS-2').fixCheck.expectedEntry, 3);
  assert.equal(fix.read.incidentEnd, DEMO.end);
  assert.ok(Math.abs(fix.read.afterEnd - Date.now() / 1000) < 5, 'when the window after the rollback ends: now');
  // linked and signed: each entry's prev is the hash of the one before, under the one key the site keeps
  assert.equal(entries[0].prev, GENESIS);
  for (let i = 1; i < entries.length; i += 1) assert.equal(entries[i].prev, hashOf(entries[i - 1]));
  assert.deepEqual(store.get(`${HEADS}/OPS-2`), { seq: 4, hash: hashOf(entries[3]) });
  const check = await call('record:check');
  const { fingerprint } = store.get(PUBLIC_KEY);
  assert.deepEqual(check, { ok: true, count: 4, head: hashOf(entries[3]), fingerprint,
    words: `Record intact: 4 entries, signed by this site's key ${fingerprint}.` });
  assert.ok(entries.every((e) => e.key === fingerprint));
});

test('a failed run, a sign-off without the fix check and the resolve gate on either side of it are entries too', async () => {
  demoLoop(); // an attached file Jira answers with {}: no telemetry in it, so the run fails
  assert.equal((await call('start', { kind: 'upload', attachmentId: '10001' }, 'OPS-5')).phase, 'queued');
  await index.runJob(pushed.at(-1));
  const { phase, error, requestId: failedId } = store.get('run:OPS-5');
  assert.deepEqual([phase, error.split(':')[0]], ['failed', 'The telemetry was refused']);
  await investigate('OPS-6');
  const transition = { issue: { key: 'OPS-6' }, user: { accountId: 'u2' } };
  const refused = await index.fixGate(transition);
  assert.equal(refused.result, false);
  jira = async (path, opts = {}) => (String(path).endsWith('/comment') && opts.method === 'POST'
    ? ok({ id: '71', author: { accountId: 'acc-5f3e9a-signer', displayName: 'Ana Lee' } }, 201) : ok({}));
  assert.equal((await call('signoff', { reason: 'Rolled back by hand; errors are flat again.' }, 'OPS-6')).signoff.by, 'Ana Lee');
  assert.deepEqual(await index.fixGate(transition), { result: true });
  const failed = entriesOf('OPS-5');
  assert.deepEqual(failed.map((e) => e.type), ['investigation-started', 'investigation-failed']);
  assert.deepEqual(failed[1].data, { requestId: failedId, kind: 'upload', error });
  const requestId = store.get('run:OPS-6').requestId;
  assert.deepEqual(entriesOf('OPS-6').slice(2).map((e) => [e.type, e.data]), [
    ['resolve-gate', { requestId, decision: 'refuse', why: refused.errorMessage }],
    ['signoff', { requestId, by: 'Ana Lee', reason: 'Rolled back by hand; errors are flat again.', commentId: '71' }],
    ['resolve-gate', { requestId, decision: 'pass', why: null }],
  ]);
  assert.equal(JSON.stringify(entriesOf('OPS-6')).includes('acc-5f3e9a-signer'), false, 'no account ID in the record');
  assert.equal((await call('record:check', {}, 'OPS-6')).count, 5);
});

test('a verdict handed to a person names its first suspect, and a run where nothing stood out says so', () => {
  const handed = record.verdictData({ requestId: 'r', kind: 'upload', verdict: { answer: null, escalation: 'unsure',
    causes: [{ service: 'cart', confidence: 0.6, verified: false, evidence: ['c2'] }] } });
  assert.deepEqual(handed, { requestId: 'r', kind: 'upload', answer: null, firstSuspect: 'cart', cited: ['c2'],
    checks: [{ check: 'Evidence failed the code check', passed: false }] });
  assert.deepEqual(record.verdictData({ requestId: 'q', kind: 'monitoring', verdict: { causes: [], nothing: { why: 'weak' } } }),
    { requestId: 'q', kind: 'monitoring', answer: null, firstSuspect: null, nothing: true, cited: [], checks: [] });
  assert.equal(record.verdictData({ requestId: 'e', kind: 'monitoring', verdict: { answer: 'checkout', causes: [] } }).band, 'unsure');
  // the entry holds how sure as the panel said it: no band for a run outside what the bands were measured on
  assert.equal(record.verdictData({ requestId: 'f', kind: 'monitoring', quietLastMinute: true,
    verdict: { answer: 'checkout', causes: [{ service: 'checkout', confidence: 0.9 }] } }).band, 'not measured here');
  assert.deepEqual(record.verdictData({ requestId: 'd', kind: 'drill' }), { requestId: 'd', kind: 'drill', answer: null, firstSuspect: null, cited: [], checks: [] });
  assert.equal(record.said('x'.repeat(400)).length, record.MAX_SAID);
  assert.equal(record.said(undefined), '');
});

// --- the site's key ----------------------------------------------------------------------------------------------

test("the site's key is made on first use, once, its private half a Forge secret that no answer ever carries", async (t) => {
  assert.equal(secrets.size, 0);
  const written = t.mock.method(kvs, 'setSecret');
  await append('OPS-7', 'investigation-started', { kind: 'sample', by: 'person', requestId: 'a' });
  const made = secrets.get(SIGNING_KEY);
  assert.match(made, /^[A-Za-z0-9+/]+=*$/);
  await append('OPS-8', 'investigation-started', { kind: 'sample', by: 'person', requestId: 'b' });
  assert.equal(secrets.get(SIGNING_KEY), made, 'the second use keeps the first key');
  // written once, only if no key is there yet (so two first uses keep one), and read after
  assert.deepEqual(written.mock.calls.map((c) => [c.arguments[0], c.arguments[2]]), [[SIGNING_KEY, { keyPolicy: 'FAIL_IF_EXISTS' }]]);
  const key = await call('record:key');
  assert.deepEqual(Object.keys(key).sort(), ['fingerprint', 'publicKey']);
  assert.deepEqual(store.get(PUBLIC_KEY), key, 'the public key is kept plainly');
  assert.equal(key.fingerprint, fingerprintOf(key.publicKey));
  for (const answer of [key, await call('record:check', {}, 'OPS-7')]) assert.equal(JSON.stringify(answer).includes(made), false);
  assert.equal(entriesOf('OPS-7')[0].key, key.fingerprint);
});

test('two first uses at the same moment keep one key, and both sign with it', async () => {
  await Promise.all([append('OPS-9', 'verdict', { n: 1 }), append('OPS-10', 'verdict', { n: 2 })]);
  const { fingerprint } = await call('record:key');
  assert.deepEqual([entriesOf('OPS-9')[0].key, entriesOf('OPS-10')[0].key], [fingerprint, fingerprint]);
  assert.equal((await call('record:check', {}, 'OPS-9')).ok, true);
  assert.equal((await call('record:check', {}, 'OPS-10')).ok, true);
});

test('the names a site keeps its key and records under are fixed, and the head entity is the one both manifests declare', () => {
  // renamed, a site's key and records would be left behind under the old names
  assert.deepEqual([SIGNING_KEY, PUBLIC_KEY, HEADS, entryKey('OPS-2', 12)], ['record-signing-key', 'record-public-key', 'record-heads', 'record:OPS-2:12']);
  for (const manifest of ['manifest.yml', 'editions/forge-only/manifest.yml']) {
    const text = readFileSync(new URL(`../${manifest}`, import.meta.url), 'utf8');
    assert.match(text, /^ {6}- name: record-heads\n {8}attributes:\n {10}seq:\n {12}type: integer\n {10}hash:\n {12}type: string\n {10}guard:\n {12}type: string\n/m, manifest);
  }
});

test('settings asking for the key before any entry makes it then; a key that cannot be kept is an error, said plainly', async (t) => {
  const { publicKey, fingerprint } = await call('record:key');
  assert.equal(fingerprint, fingerprintOf(publicKey));
  await append('OPS-11', 'verdict', { n: 1 });
  assert.equal(entriesOf('OPS-11')[0].key, fingerprint);
  store.clear(); secrets.clear();
  const logged = quiet(t);
  const setSecret = mock.method(secrets, 'set', () => { throw new Error('secrets are down'); });
  try {
    assert.deepEqual(await call('record:key'), { error: "Sherlog could not read this site's signing key just now. Try again in a minute." });
    await assert.rejects(append('OPS-11', 'verdict', { n: 1 }), /secrets are down/);
  } finally {
    setSecret.mock.restore();
  }
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments.map(String)), [['sherlog record key not read', 'Error: secrets are down']]);
  assert.equal(store.get(PUBLIC_KEY), undefined);
});

// --- appends at the same moment, and the bounds ----------------------------------------------------------------------

test('appends at the same moment never claim the same number: each loser reads the new head and tries again', async () => {
  const steps = Array.from({ length: 6 }, (_, i) => append('OPS-12', 'resolve-gate', { decision: 'refuse', n: i }));
  const written = await Promise.all(steps);
  assert.deepEqual(written.map((e) => e.seq).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
  assert.ok(conflicts.length >= 5, 'the head moved under the losers, and their writes were refused whole');
  const entries = entriesOf('OPS-12');
  assert.deepEqual(entries.map((e) => e.data.n).sort(), [0, 1, 2, 3, 4, 5], 'every append kept, none written over');
  assert.equal((await call('record:check', {}, 'OPS-12')).words.startsWith('Record intact: 6 entries'), true);
});

test('an append that keeps losing gives up with the refusal; one whose head row cannot be made is refused too', async () => {
  await append('OPS-13', 'verdict', { n: 1 });
  const transact = mock.method(kvs, 'transact', () => ({ set() { return this; }, async execute() { throw new Error('a condition does not hold'); } }));
  try {
    await assert.rejects(append('OPS-13', 'verdict', { n: 2 }), /a condition does not hold/);
    assert.equal(transact.mock.callCount(), 8);
  } finally {
    transact.mock.restore();
  }
  const entity = mock.method(kvs, 'entity', () => ({ get: async () => undefined, set: async () => { throw new Error('storage is down'); } }));
  try {
    await assert.rejects(append('OPS-14', 'verdict', { n: 1 }), /storage is down/);
  } finally {
    entity.mock.restore();
  }
  assert.equal(entriesOf('OPS-13').length, 1);
});

test('the first appends to an incident at the same moment make one head row between them', async () => {
  await Promise.all([append('OPS-15', 'verdict', { n: 1 }), append('OPS-15', 'verdict', { n: 2 })]);
  assert.equal(store.get(`${HEADS}/OPS-15`).seq, 2);
  assert.ok(conflicts.some((c) => c === `${HEADS}/OPS-15 exists`), 'the second head row was refused, not written over the first');
});

test('an entry over the size bound, or one past the most an incident keeps, is refused, logged, and nothing is written', async (t) => {
  // an entry's size but for its reason: the same on every first entry of an incident with a key this long
  const bare = Buffer.byteLength(canonical(await append('OPS-90', 'signoff', { reason: '' })));
  await assert.rejects(append('OPS-16', 'signoff', { reason: 'x'.repeat(MAX_ENTRY_BYTES - bare + 1) }),
    new RegExp(`entry of ${MAX_ENTRY_BYTES + 1} bytes is over ${MAX_ENTRY_BYTES}$`));
  assert.equal(store.get(entryKey('OPS-16', 1)), undefined);
  const fits = await append('OPS-16', 'signoff', { reason: 'y'.repeat(MAX_ENTRY_BYTES - bare) });
  assert.equal(Buffer.byteLength(canonical(fits)), MAX_ENTRY_BYTES, 'an entry of exactly the bound is kept');
  store.set(`${HEADS}/OPS-17`, { seq: MAX_ENTRIES, hash: GENESIS });
  await assert.rejects(append('OPS-17', 'verdict', {}), new RegExp(`full: ${MAX_ENTRIES} entries$`));
  const logged = quiet(t);
  assert.equal(await record.note('OPS-17', 'verdict', {}), null, 'a step is never failed by its record');
  assert.match(logged.mock.calls[0].arguments[0], /^sherlog record: the verdict entry of OPS-17 was not written$/);
  assert.equal(store.get(entryKey('OPS-17', MAX_ENTRIES + 1)), undefined);
});

// --- Check the record: what a change to storage looks like ----------------------------------------------------------

/** A record of four entries on OPS-20, as the loop writes them. */
async function fourEntries() {
  for (const [type, data] of [['investigation-started', { kind: 'sample', by: 'person' }], ['verdict', { answer: 'cart' }],
    ['rollback-requested', { change: 'OPS-21' }], ['fix-check', { result: 'cleared' }]]) await append('OPS-20', type, data);
  return (await call('record:check', {}, 'OPS-20')).fingerprint;
}
const checked = () => call('record:check', {}, 'OPS-20');

test('a field edited in storage after it was written is named, with its entry and why', async () => {
  await fourEntries();
  const kept = store.get(entryKey('OPS-20', 2));
  store.set(entryKey('OPS-20', 2), { ...kept, data: { answer: 'payment' } });
  const check = await checked();
  assert.deepEqual([check.ok, check.entry, check.count], [false, 2, 4]);
  assert.equal(check.words, 'Record not intact: entry 2 of 4 fails: its signature does not verify with this key: it was changed after it was signed.');
});

test('an entry deleted from storage is named as missing; entries swapped between their keys, as out of order', async () => {
  await fourEntries();
  const [second, third] = [store.get(entryKey('OPS-20', 2)), store.get(entryKey('OPS-20', 3))];
  store.delete(entryKey('OPS-20', 3));
  assert.equal((await checked()).words, 'Record not intact: entry 3 of 4 fails: it is missing.');
  store.set(entryKey('OPS-20', 3), second);
  store.set(entryKey('OPS-20', 2), third);
  assert.equal((await checked()).words, 'Record not intact: entry 2 of 4 fails: it says it is entry 3: an entry before it was removed, or the entries were reordered.');
});

test("the whole record re-signed with another key and that key put in the public key's place: it checks out, under another fingerprint", async () => {
  const site = await fourEntries();
  const other = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  store.set(PUBLIC_KEY, { publicKey: other, fingerprint: fingerprintOf(other) });
  const check = await checked();
  assert.equal(check.words, `Record not intact: entry 1 of 4 fails: it was signed with the key ${site}, not ${fingerprintOf(other)}.`);
});

test('entries storage cannot read are an error to try again, not a missing entry; an incident with no entry has no record yet', async (t) => {
  await fourEntries();
  batchFails = true;
  const logged = quiet(t);
  assert.deepEqual(await checked(), { error: 'Sherlog could not read the record just now. Try again in a minute.' });
  assert.deepEqual(logged.mock.calls[0].arguments.map(String), ['sherlog record check failed', 'Error: 4 entries of the record of OPS-20 could not be read']);
  batchFails = false;
  store.clear(); secrets.clear();
  assert.deepEqual(await call('record:check', {}, 'OPS-99'), { ok: true, count: 0, words: 'No record yet: nothing decisive has happened on this incident.' });
  assert.equal(store.get(PUBLIC_KEY), undefined, 'checking an incident with no record makes no key');
});

test('a long record is read 25 keys at a time, as Forge reads a batch', async () => {
  for (let i = 0; i < 60; i += 1) await append('OPS-22', 'resolve-gate', { decision: 'refuse', n: i });
  const check = await call('record:check', {}, 'OPS-22');
  assert.deepEqual([check.ok, check.count], [true, 60]);
});

// --- the export, checked outside Jira -----------------------------------------------------------------------------

test('Export the record attaches it to the incident as the person; the script checks it with the public key alone', async () => {
  const sent = demoLoop();
  await investigate('OPS-2');
  await call('rollback');
  const exported = await call('record:export');
  assert.match(exported.attached, /^sherlog-record-OPS-2-\d{8}T\d{6}Z\.json$/);
  const [attachment] = sent.attachments;
  assert.deepEqual([attachment.as, attachment.path, attachment.method], ['user', '/rest/api/3/issue/OPS-2/attachments', 'POST']);
  assert.equal(attachment.headers['X-Atlassian-Token'], 'no-check');
  const doc = attachedDoc(attachment);
  const key = store.get(PUBLIC_KEY);
  assert.deepEqual({ ...doc, exportedAt: undefined, entries: undefined }, { format: 'sherlog-record/1', issue: 'OPS-2', exportedAt: undefined,
    publicKey: key.publicKey, fingerprint: key.fingerprint, head: hashOf(doc.entries[2]), check: exported.words, entries: undefined });
  assert.equal(JSON.stringify(doc).includes(secrets.get(SIGNING_KEY)), false, 'the private key never leaves its secret');

  const dir = mkdtempSync(join(tmpdir(), 'sherlog-record-'));
  const file = join(dir, exported.attached);
  writeFileSync(file, JSON.stringify(doc));
  const intact = verifyScript(file, '--key', key.publicKey, '--head', hashOf(doc.entries[1]));
  assert.equal(intact.status, 0, intact.stderr);
  assert.deepEqual(intact.stdout.trim().split('\n'), [`OPS-2: Record intact: 3 entries, signed by this site's key ${key.fingerprint}.`,
    `Chain head: ${doc.head}`, ...doc.entries.map(entryLine), 'The chain head given is entry 2 of 3: nothing up to it was changed or dropped.']);

  const changed = structuredClone(doc);
  changed.entries[1].data.answer = 'payment';
  writeFileSync(file, JSON.stringify(changed));
  const broken = verifyScript(file, '--key', key.publicKey);
  assert.equal(broken.status, 1);
  assert.equal(broken.stdout.trim(), 'OPS-2: Record not intact: entry 2 of 3 fails: its signature does not verify with this key: it was changed after it was signed.');

  // the newest entry dropped, and its head with it: still a chain, but not the one the review printed
  writeFileSync(file, JSON.stringify({ ...doc, entries: doc.entries.slice(0, 2) }));
  const cut = verifyScript(file, '--key', key.publicKey, '--head', doc.head);
  assert.equal(cut.status, 1);
  assert.equal(cut.stdout.trim().split('\n').at(-1), 'The chain head given is not in this record: an entry up to it was changed or dropped.');

  // re-signed with another key: it checks out against the key in the file, which the script says to compare
  writeFileSync(file, JSON.stringify(doc));
  const own = verifyScript(file);
  assert.equal(own.status, 0);
  assert.equal(own.stdout.split('\n')[0], `No --key given: checked with the key in the file, ${key.fingerprint}. Compare it with the fingerprint in Sherlog settings.`);
  const other = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  assert.equal(verifyScript(file, '--key', other).status, 1);

  // a record broken in storage is exported as it is, for the auditor to see, with no chain head
  store.set(entryKey('OPS-2', 1), { ...store.get(entryKey('OPS-2', 1)), by: 'someone else' });
  const again = await call('record:export');
  const broken2 = attachedDoc(sent.attachments[1]);
  assert.deepEqual([broken2.head, broken2.check, again.words], [null, 'Record not intact: entry 1 of 3 fails: its signature does not verify with this key: it was changed after it was signed.', broken2.check]);
});

test('the script refuses what it cannot read, with exit 2: no file, a file that is not a record, a key that is not one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sherlog-record-'));
  const file = join(dir, 'other.json');
  writeFileSync(file, JSON.stringify({ format: 'sherlog-incident/1' }));
  for (const [args, said] of [[[], /^usage: /], [[join(dir, 'none.json')], /^Could not read /], [[file], /^Not a sherlog-record\/1 file\.$/],
    [[file, '--nope'], /Unknown option '--nope'/]]) {
    const run = verifyScript(...args);
    assert.equal(run.status, 2, args.join(' '));
    assert.match(run.stderr.trim(), said);
  }
  writeFileSync(file, JSON.stringify({ format: 'sherlog-record/1', issue: 'OPS-2', entries: [] }));
  const notKey = verifyScript(file, '--key', 'not-a-key');
  assert.equal(notKey.status, 2);
  assert.equal(notKey.stderr.trim(), 'The key given is not an Ed25519 public key (base64 SPKI).');
});

test('the export is for people who can edit the incident; one with no record, or one Jira refuses, says why', async (t) => {
  const sent = demoLoop();
  assert.deepEqual(await call('record:export', {}, 'OPS-30'), { error: 'No record yet: nothing decisive has happened on this incident.' });
  await append('OPS-30', 'verdict', { answer: 'cart' });
  lacking.add('EDIT_ISSUES OPS-30');
  assert.match((await call('record:export', {}, 'OPS-30')).error, /^Only people who can edit OPS-30 in Jira can do this/);
  lacking.clear();
  const answers = [403, 500];
  jira = async (path) => (String(path).endsWith('/attachments') ? ok({}, answers.shift()) : ok({}));
  assert.deepEqual(await call('record:export', {}, 'OPS-30'), { error: 'Jira refused the file: attaching it needs the Create attachments permission on OPS-30.' });
  assert.deepEqual(await call('record:export', {}, 'OPS-30'), { error: 'Jira refused the file (500). Try again in a minute.' });
  const logged = quiet(t);
  jira = async () => { throw new Error('network'); };
  assert.deepEqual(await call('record:export', {}, 'OPS-30'), { error: 'Sherlog could not read the record just now. Try again in a minute.' });
  assert.deepEqual(logged.mock.calls.map((c) => c.arguments.map(String)), [['sherlog record export failed', 'Error: network']]);
  assert.equal(sent.attachments.length, 0);
});

// --- the review -------------------------------------------------------------------------------------------------

test("the review's Record section lists each entry, says the record is intact under the site's key, and prints its head", async () => {
  const sent = demoLoop();
  await investigate('OPS-2');
  await call('rollback');
  assert.equal((await call('pir', { spaceId: '98305' })).url, 'https://acme.atlassian.net/wiki/spaces/OPS/pages/777');
  const adf = JSON.parse(sent.pages[0].body.value);
  const at = adf.content.findIndex((n) => n.type === 'heading' && n.content[0].text === 'Record');
  assert.ok(at > 0, 'a Record section');
  const [words, head, list] = adf.content.slice(at + 1, at + 4);
  const { fingerprint } = store.get(PUBLIC_KEY);
  const entries = entriesOf('OPS-2');
  assert.match(words.content[0].text, new RegExp(`^Record intact: 3 entries, signed by this site's key ${fingerprint}\\. Every decisive step`));
  assert.deepEqual(head.content.map((c) => c.text), ['Chain head: ', hashOf(entries[2])]);
  assert.deepEqual(list.content.map((item) => item.content[0].content[0].text), entries.map(entryLine));
  assert.equal(adf.content[at + 4].content[0].text, 'Action items');
});

test('a review whose record is broken says which entry fails, with no chain head; one whose record cannot be read has no section', async (t) => {
  const sent = demoLoop();
  await investigate('OPS-2');
  store.delete(entryKey('OPS-2', 1));
  await call('pir', { spaceId: '98305' });
  const texts = (adf) => adf.content.filter((n) => n.type === 'paragraph').map((p) => p.content.map((c) => c.text).join(''));
  const broken = JSON.parse(sent.pages[0].body.value);
  assert.ok(texts(broken).some((p) => p.startsWith('Record not intact: entry 1 of 2 fails: it is missing.')));
  assert.ok(!texts(broken).some((p) => p.startsWith('Chain head')));
  store.set('run:OPS-2', { ...store.get('run:OPS-2'), pirUrl: undefined });
  batchFails = true;
  const logged = quiet(t);
  await call('pir', { spaceId: '98305' });
  const unread = JSON.parse(sent.pages[1].body.value);
  assert.ok(!unread.content.some((n) => n.type === 'heading' && n.content[0].text === 'Record'));
  assert.ok(logged.mock.calls.some((c) => c.arguments[0] === 'sherlog record not read for the review'));
});

test("a demo incident's chain of rollbacks: a wrong one first on purpose, the fix check that points back, the next request, the fix verified; each an entry, and the review tells it", async () => {
  const sent = demoLoop();
  await investigate('OPS-2');
  const filed = [];
  const comments = [];
  const loop = jira;
  jira = async (path, opts = {}, as = 'app') => {
    const p = String(path);
    if (p.endsWith('/rest/api/3/issue') && opts.method === 'POST') {
      filed.push(JSON.parse(opts.body).fields);
      return ok({ key: `OPS-${2 + filed.length}` }, 201);
    }
    if (p.endsWith('/comment') && opts.method === 'POST') comments.push(JSON.stringify(JSON.parse(opts.body).body));
    return loop(path, opts, as);
  };
  // nothing to follow before a rollback was asked for and checked
  assert.match((await call('rollback', { next: true })).error, /^A next rollback can be requested once a fix check found the outage still going and said where to look next\.$/);
  // checkout calls email, so the outage reached it: rolled back first, on purpose
  const wrong = await call('rollback', { wrongFirst: true });
  assert.deepEqual([wrong.key, wrong.service, wrong.tried, wrong.expectedEntry], ['OPS-3', 'checkout', undefined, 3]);
  assert.equal(filed[0].summary, '[Demo store] Roll back checkout: wrong on purpose, demo for OPS-2 (Sherlog)');
  assert.ok(JSON.stringify(filed[0].description).includes('This request rolls back checkout first on purpose, on the demo store'));
  assert.deepEqual([store.get('run:OPS-2').rollbackKey, store.get('run:OPS-2').rollbackOf], ['OPS-3', 'checkout']);
  assert.match((await call('rollback', { next: true })).error, /^A next rollback can be requested once/); // not checked yet
  const first = (await call('verifyFix')).fixCheck;
  assert.deepEqual([first.cleared, first.service, first.named, first.tried], [false, 'checkout', 'email', undefined]);
  assert.deepEqual(first.next, { back: false, next: 'email', explains: 2, of: 2 });
  // the next request, where the check pointed: the first is kept, the fix check starts over, the signed list stands
  const next = await call('rollback', { next: true });
  assert.deepEqual(next, { key: 'OPS-4', type: 'Task', service: 'email', tried: [{ service: 'checkout', rollbackKey: 'OPS-3', next: first.next }] });
  assert.equal(filed[1].summary, '[Demo store] Roll back email: root cause of OPS-2 (Sherlog)');
  const asked = JSON.stringify(filed[1].description);
  assert.ok(asked.includes('Rolled back before, and the outage went on') && asked.includes('written before the first rollback, and it still stands.'), asked);
  const run = store.get('run:OPS-2');
  assert.deepEqual([run.rollbackKey, run.rollbackOf, 'fixCheck' in run, run.expectedEntry], ['OPS-4', 'email', false, 3]);
  assert.deepEqual(run.expected, wrong.expected);
  assert.deepEqual(run.tried, next.tried);
  assert.deepEqual(store.get('rollback:OPS-4'), { issueKey: 'OPS-2' });
  assert.match((await call('rollback', { next: true })).error, /^A next rollback can be requested once/); // asked twice
  const second = (await call('verifyFix')).fixCheck;
  assert.deepEqual([second.cleared, second.service, second.named, second.tried], [true, 'email', undefined, ['checkout']]);
  assert.equal(second.expected.every((r) => r.back), true);
  assert.match(comments.at(-1), /with email rolled back, and it stopped\. Signed before the rollback \(entry 3 of the incident's record\): .* Rolled back before it, and the outage went on: checkout\. On your own store,/);
  // each step is an entry of the signed record, and the record is intact
  const lines = entriesOf('OPS-2').map((e) => entryLine(e).split(' · ')[2]);
  assert.equal(lines.length, 6);
  assert.ok(lines[2].startsWith('Rollback of checkout requested: OPS-3 (demo: a wrong service, rolled back first on purpose); what fixed will look like written down: '), lines[2]);
  assert.equal(lines[3], 'Fix check: the outage was still going (checkout error_rate, email error_rate); 0 of 2 written down came back');
  assert.equal(lines[4], 'Rollback of email requested: OPS-4, for ReplicaSet email-xljqzn26qq in namespace shop, after the rollback of checkout (OPS-3) did not stop the outage');
  assert.match(lines[5], /^Fix check: the outage stopped; (\d) of \1 written down came back$/);
  assert.equal((await call('record:check')).ok, true);
  // the review tells the chain: what was rolled back first and what that showed, then the fix
  await call('pir', { spaceId: '98305' });
  const review = JSON.stringify(sent.pages.at(-1));
  assert.ok(review.includes('Rolled back before, and the outage went on'), review);
  assert.ok(review.includes(" (OPS-3). What the rollback showed: checkout is still abnormal, and so is email, which it calls: checkout's trouble may come from email. Look next at email"));
  assert.ok(review.includes('Rolled back before it, and the outage went on: checkout.'));
});
