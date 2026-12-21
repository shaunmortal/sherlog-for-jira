// The incident record's chain (src/record-chain.js): canonical JSON, each entry linked to the one before by SHA-256
// and signed with the site's Ed25519 key, and the check that recomputes both and says, in words, which entry fails and
// why. Keys are made here, at random, for each test: no key is written in this file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { GENESIS, canonical, fingerprintOf, hashOf, signedEntry, verifyChain } from '../src/record-chain.js';
import { entryLine, recordWords } from '../src/record-words.js';

const pair = () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { privateKey, publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
};
const SITE = pair();
const AT = Date.UTC(2026, 11, 6, 9, 30);
const STEPS = [
  ['investigation-started', { kind: 'monitoring', by: 'automation', requestId: 'r1' }],
  ['verdict', { requestId: 'r1', answer: 'checkout', band: 'very likely', cited: ['c1', 'c3'], checks: [{ check: 'Evidence checked by code', passed: true }] }],
  ['rollback-requested', { requestId: 'r1', change: 'OPS-44', service: 'checkout', deploy: { replicaset: 'checkout-7d9f', namespace: 'shop', at: 1764999000 } }],
  ['fix-check', { requestId: 'r1', result: 'cleared', service: 'checkout', method: 'monitoring', stillAbnormal: [], read: { incidentEnd: 1765000000, afterEnd: 1765001200 } }],
];

/** A record of `steps`, each entry after the one before, signed with `key`. */
function chain(steps = STEPS, key = SITE, issue = 'OPS-12') {
  const entries = [];
  let head = { seq: 0, hash: GENESIS };
  for (const [i, [type, data]] of steps.entries()) {
    const entry = signedEntry({ issue, type, data, at: AT + i * 1000 }, head, key.privateKey, key.publicKey);
    entries.push(entry);
    head = { seq: entry.seq, hash: hashOf(entry) };
  }
  return entries;
}

// --- canonical JSON --------------------------------------------------------------------------------------------

test('canonical JSON sorts keys at every depth and leaves no space, so the same entry is always the same bytes', () => {
  assert.equal(canonical({ b: 1, a: { d: [3, { z: true, y: null }], c: 'x' } }), '{"a":{"c":"x","d":[3,{"y":null,"z":true}]},"b":1}');
  assert.equal(canonical({ b: 2, a: 1 }), canonical({ a: 1, b: 2 }));
  assert.equal(canonical([]), '[]');
  assert.equal(canonical({}), '{}');
  assert.equal(canonical('a "quoted" é'), '"a \\"quoted\\" é"');
  assert.equal(canonical(-0.5), '-0.5');
  assert.equal(canonical(false), 'false');
  assert.equal(canonical(null), 'null');
});

test('canonical JSON leaves out a key whose value is undefined and writes an undefined in an array as null, as JSON does', () => {
  assert.equal(canonical({ a: undefined, b: 1 }), '{"b":1}');
  assert.equal(canonical([undefined, 1]), '[null,1]');
  const value = { z: [1, { y: 'two', x: [undefined] }], a: undefined };
  assert.deepEqual(JSON.parse(canonical(value)), JSON.parse(JSON.stringify(value)));
});

test('canonical JSON sorts keys by their UTF-16 code units, as RFC 8785 does', () => {
  assert.equal(canonical({ é: 1, z: 2, Z: 3, 10: 4, 9: 5 }), '{"10":4,"9":5,"Z":3,"z":2,"é":1}');
});

test('canonical JSON refuses a number JSON cannot hold, rather than write it as null', () => {
  for (const bad of [Number.NaN, Infinity, -Infinity]) {
    assert.throws(() => canonical({ n: bad }), /not a finite number/);
  }
});

// --- the chain ---------------------------------------------------------------------------------------------------

test('each entry is numbered from 1, names its incident and the key that signed it, and links to the SHA-256 of the one before', () => {
  const entries = chain();
  assert.deepEqual(entries.map((e) => e.seq), [1, 2, 3, 4]);
  assert.equal(entries[0].prev, GENESIS);
  assert.equal(GENESIS, '0'.repeat(64));
  for (let i = 1; i < entries.length; i += 1) {
    const { sig, ...body } = entries[i - 1];
    assert.equal(entries[i].prev, createHash('sha256').update(canonical(body)).digest('hex'));
    assert.match(sig, /^[A-Za-z0-9+/]{86}==$/, 'an Ed25519 signature: 64 bytes, in base64');
  }
  assert.deepEqual(Object.keys(entries[0]).sort(), ['at', 'data', 'issue', 'key', 'prev', 'seq', 'sig', 'type', 'v']);
  assert.deepEqual({ ...entries[0], sig: null, prev: null }, { v: 1, issue: 'OPS-12', seq: 1, at: AT, prev: null, type: 'investigation-started',
    data: STEPS[0][1], key: fingerprintOf(SITE.publicKey), sig: null });
});

test('an entry is signed over its canonical bytes without the signature, and its hash is of those same bytes', () => {
  const [entry] = chain();
  const { sig, ...body } = entry;
  const bytes = Buffer.from(canonical(body));
  assert.equal(hashOf(entry), createHash('sha256').update(bytes).digest('hex'));
  assert.equal(sig, sign(null, bytes, SITE.privateKey).toString('base64'), 'Ed25519 signatures are deterministic');
  assert.equal(hashOf({ ...entry, sig: 'anything' }), hashOf(entry), 'the signature is not part of what is hashed');
});

test("the key's fingerprint is the first 64 bits of the SHA-256 of its public key, in four groups", () => {
  const fp = fingerprintOf(SITE.publicKey);
  assert.match(fp, /^[0-9a-f]{4}( [0-9a-f]{4}){3}$/);
  assert.equal(fp.replaceAll(' ', ''), createHash('sha256').update(Buffer.from(SITE.publicKey, 'base64')).digest('hex').slice(0, 16));
  assert.notEqual(fingerprintOf(pair().publicKey), fp);
});

test('an intact record says how many entries, the hash at its head and the key that signed them', () => {
  const entries = chain();
  const result = verifyChain(entries, SITE.publicKey, 'OPS-12');
  assert.deepEqual(result, { ok: true, count: 4, head: hashOf(entries[3]), hashes: entries.map(hashOf), fingerprint: fingerprintOf(SITE.publicKey) });
  assert.equal(recordWords(result), `Record intact: 4 entries, signed by this site's key ${fingerprintOf(SITE.publicKey)}.`);
  assert.equal(recordWords(verifyChain(entries.slice(0, 1), SITE.publicKey)), `Record intact: 1 entry, signed by this site's key ${fingerprintOf(SITE.publicKey)}.`);
});

test('an empty record is intact, and says nothing has been recorded yet', () => {
  const result = verifyChain([], SITE.publicKey, 'OPS-12');
  assert.deepEqual(result, { ok: true, count: 0, head: GENESIS, hashes: [], fingerprint: fingerprintOf(SITE.publicKey) });
  assert.equal(recordWords(result), 'No record yet: nothing decisive has happened on this incident.');
});

// --- tampering, each caught at the entry it touches, with why --------------------------------------------------------

/** The check's answer on a record changed by `tamper` (given a copy), and its words. */
function tampered(tamper, key = SITE.publicKey, issue = 'OPS-12') {
  const entries = structuredClone(chain());
  const result = verifyChain(tamper(entries) ?? entries, key, issue);
  return { ...result, words: recordWords(result) };
}

test("a field edited after the entry was signed fails that entry's signature", () => {
  const r = tampered((e) => { e[1].data.answer = 'payment'; });
  assert.deepEqual([r.ok, r.entry, r.count], [false, 2, 4]);
  assert.equal(r.why, 'its signature does not verify with this key: it was changed after it was signed');
  assert.equal(r.words, 'Record not intact: entry 2 of 4 fails: its signature does not verify with this key: it was changed after it was signed.');
  assert.equal(tampered((e) => { e[3].at += 1; }).entry, 4);
  assert.equal(tampered((e) => { e[0].type = 'verdict'; }).entry, 1);
});

test('an entry edited and its signature replaced by one from another key still fails, as does a signature that is not one', () => {
  const other = pair();
  const forged = tampered((e) => {
    e[2].data.change = 'OPS-45';
    const { sig, ...body } = e[2];
    e[2].sig = sign(null, Buffer.from(canonical(body)), other.privateKey).toString('base64');
  });
  assert.deepEqual([forged.ok, forged.entry], [false, 3]);
  for (const sig of ['', 'not base64 at all', 42, null, undefined]) {
    const r = tampered((e) => { e[0].sig = sig; });
    assert.deepEqual([r.ok, r.entry], [false, 1], String(sig));
  }
});

test('an entry dropped from the middle is named as missing, or as out of place when the rest close up', () => {
  const holed = tampered((e) => { e[1] = null; });
  assert.deepEqual([holed.ok, holed.entry], [false, 2]);
  assert.equal(holed.why, 'it is missing');
  const closed = tampered((e) => e.filter((_, i) => i !== 1));
  assert.deepEqual([closed.ok, closed.entry, closed.count], [false, 2, 3]);
  assert.equal(closed.why, 'it says it is entry 3: an entry before it was removed, or the entries were reordered');
});

test('entries reordered fail at the first one out of place, renumbered or not', () => {
  const swapped = tampered((e) => [e[0], e[2], e[1], e[3]]);
  assert.deepEqual([swapped.ok, swapped.entry], [false, 2]);
  assert.match(swapped.why, /^it says it is entry 3/);
  const renumbered = tampered((e) => {
    [e[1], e[2]] = [e[2], e[1]];
    e[1].seq = 2;
    e[2].seq = 3;
  });
  assert.deepEqual([renumbered.ok, renumbered.entry], [false, 2]);
  assert.equal(renumbered.why, 'its link to entry 1 does not match: an entry before it was changed, removed or reordered');
});

test("an entry re-signed after an edit, so its own signature holds, breaks the next entry's link", () => {
  const r = tampered((e) => {
    e[1].data.answer = 'payment';
    const { sig, ...body } = e[1];
    e[1].sig = sign(null, Buffer.from(canonical(body)), SITE.privateKey).toString('base64');
  });
  assert.deepEqual([r.ok, r.entry], [false, 3]);
  assert.equal(r.why, 'its link to entry 2 does not match: an entry before it was changed, removed or reordered');
});

test("a record signed by another key fails at its first entry, naming both keys; checked with that key, it holds", () => {
  const other = pair();
  const entries = chain(STEPS, other);
  const r = verifyChain(entries, SITE.publicKey, 'OPS-12');
  assert.deepEqual([r.ok, r.entry], [false, 1]);
  assert.equal(r.why, `it was signed with the key ${fingerprintOf(other.publicKey)}, not ${fingerprintOf(SITE.publicKey)}`);
  assert.equal(verifyChain(entries, other.publicKey, 'OPS-12').ok, true);
  // an entry that claims the site's key but was signed by another
  const claimed = tampered((e) => {
    const forged = chain(STEPS, other);
    e[0] = { ...forged[0], key: fingerprintOf(SITE.publicKey) };
  });
  assert.deepEqual([claimed.ok, claimed.entry], [false, 1]);
  assert.match(claimed.why, /^its signature does not verify/);
});

test("an entry whose key field was changed fails its signature, and is not said to name another key unless it names one", () => {
  const fp = fingerprintOf(SITE.publicKey);
  for (const key of [`x${fp}`, `${fp}x`, 'not a key', undefined]) {
    const r = tampered((e) => { e[0].key = key; });
    assert.deepEqual([r.ok, r.entry, r.why], [false, 1, 'its signature does not verify with this key: it was changed after it was signed'], String(key));
  }
});

test("an entry of another incident is refused, and the check needs no incident to be named", () => {
  const r = tampered((e) => e, SITE.publicKey, 'OPS-13');
  assert.deepEqual([r.ok, r.entry, r.why], [false, 1, 'it belongs to OPS-12, not OPS-13']);
  assert.equal(verifyChain(chain(), SITE.publicKey).ok, true);
});

test('an entry that is not an object is named as missing', () => {
  for (const bad of ['text', 7, []]) assert.deepEqual(tampered((e) => { e[0] = bad; }).why, 'it is missing');
});

test('a public key that is not one is refused before any entry is checked', () => {
  assert.throws(() => verifyChain(chain(), 'not-a-key'), /not an Ed25519 public key/);
  const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  assert.throws(() => verifyChain(chain(), rsa), /not an Ed25519 public key/);
});

// --- each entry in words, for the review ---------------------------------------------------------------------------

test('each kind of entry reads as one line in words', () => {
  const line = (type, data) => entryLine({ seq: 3, at: Date.UTC(2026, 11, 6, 9, 30, 5), type, data });
  assert.equal(line('investigation-started', { kind: 'monitoring', by: 'automation' }),
    '#3 · 2026-12-06 09:30:05 UTC · Investigation started from monitoring, by automation');
  assert.equal(line('investigation-started', { kind: 'sample', by: 'person' }).split(' · ')[2], 'Investigation started from the sample outage, by a person');
  assert.equal(line('investigation-started', { kind: 'upload', by: 'rovo' }).split(' · ')[2], 'Investigation started from an attached file, by Rovo');
  assert.equal(line('investigation-started', { kind: 'drill', by: 'alert intake' }).split(' · ')[2], 'Investigation started from a drill, by alert intake');
  assert.equal(line('investigation-started', { kind: 'moriarty', by: 'person' }).split(' · ')[2], 'Investigation started from Moriarty, by a person');
  assert.equal(line('investigation-started', { kind: 'a new kind', by: 'person' }).split(' · ')[2], 'Investigation started from a new kind, by a person');
  assert.equal(line('verdict', { answer: 'checkout', band: 'very likely', cited: ['c1', 'c3'],
    checks: [{ check: 'Evidence checked by code', passed: true }, { check: 'Explains 2 of the 3 abnormal services', passed: null }] }).split(' · ')[2],
  'Verdict: root cause checkout, very likely; cites c1, c3; Evidence checked by code (passed), Explains 2 of the 3 abnormal services');
  assert.equal(line('verdict', { answer: null, firstSuspect: 'cart', cited: [], checks: [{ check: 'Evidence failed the code check', passed: false }] }).split(' · ')[2],
    'Verdict: handed to a person, first suspect cart; Evidence failed the code check (failed)');
  assert.equal(line('verdict', { answer: null, firstSuspect: null, cited: [], checks: [] }).split(' · ')[2], 'Verdict: handed to a person');
  assert.equal(line('verdict', { nothing: true, cited: [], checks: [] }).split(' · ')[2], 'Verdict: nothing stands out');
  assert.equal(line('investigation-failed', { error: 'The investigation took too long.' }).split(' · ')[2],
    'Investigation failed: The investigation took too long.');
  assert.equal(line('rollback-requested', { change: 'OPS-44', service: 'checkout', deploy: { replicaset: 'checkout-7d9f', namespace: 'shop' } }).split(' · ')[2],
    'Rollback of checkout requested: OPS-44, for ReplicaSet checkout-7d9f in namespace shop');
  assert.equal(line('rollback-requested', { change: 'OPS-44', service: 'checkout', deploy: { replicaset: 'checkout-7d9f', namespace: null } }).split(' · ')[2],
    'Rollback of checkout requested: OPS-44, for ReplicaSet checkout-7d9f');
  assert.equal(line('rollback-requested', { change: 'OPS-44', service: 'checkout', deploy: null }).split(' · ')[2], 'Rollback of checkout requested: OPS-44');
  // what fixed will look like, written down with the request, and how many of those readings came back at the fix check
  const reading = { service: 'checkout', metric: 'error_rate', healthy: 0.01, now: 0.3, limit: 0.02 };
  assert.equal(line('rollback-requested', { change: 'OPS-44', service: 'checkout', deploy: null, expects: [reading, reading] }).split(' · ')[2],
    'Rollback of checkout requested: OPS-44; what fixed will look like written down: 2 readings to come back');
  assert.equal(line('rollback-requested', { change: 'OPS-44', service: 'checkout', deploy: null, expects: [reading] }).split(' · ')[2],
    'Rollback of checkout requested: OPS-44; what fixed will look like written down: 1 reading to come back');
  assert.equal(line('fix-check', { result: 'cleared', stillAbnormal: [], held: { back: 2, of: 2 } }).split(' · ')[2], 'Fix check: the outage stopped; 2 of 2 written down came back');
  // the change named can be an Argo CD sync, a Flux revision or a Helm release revision, not only a ReplicaSet
  const of = (deploy) => line('rollback-requested', { change: 'OPS-44', service: 'checkout', deploy }).split(' · ')[2];
  assert.equal(of({ kind: 'replicaset', replicaset: 'checkout-7d9f', namespace: 'shop' }),
    'Rollback of checkout requested: OPS-44, for ReplicaSet checkout-7d9f in namespace shop');
  assert.equal(of({ kind: 'argocd', app: 'shop-checkout', namespace: 'argocd' }),
    'Rollback of checkout requested: OPS-44, for the Argo CD sync of Application shop-checkout in namespace argocd');
  assert.equal(of({ kind: 'flux', object: 'HelmRelease', name: 'checkout', revision: '1.4.2', namespace: 'shop' }),
    'Rollback of checkout requested: OPS-44, for Flux HelmRelease checkout at revision 1.4.2 in namespace shop');
  assert.equal(of({ kind: 'helm', release: 'checkout', revision: 7, namespace: null }),
    'Rollback of checkout requested: OPS-44, for revision 7 of Helm release checkout');
  assert.equal(of({ kind: 'argocd', app: null, namespace: null }), 'Rollback of checkout requested: OPS-44, for an Argo CD sync');
  assert.equal(of({ kind: 'datadog', version: '1.5.0' }), 'Rollback of checkout requested: OPS-44, for version 1.5.0');
  assert.equal(of({ kind: 'datadog' }), 'Rollback of checkout requested: OPS-44, for a new version');
  assert.equal(line('fix-check', { result: 'cleared', stillAbnormal: [] }).split(' · ')[2], 'Fix check: the outage stopped');
  assert.equal(line('fix-check', { result: 'partly', stillAbnormal: ['cart cpu_pct'] }).split(' · ')[2],
    "Fix check: the outage's symptoms stopped, other readings still abnormal (cart cpu_pct)");
  assert.equal(line('fix-check', { result: 'still going', stillAbnormal: [] }).split(' · ')[2], 'Fix check: the outage was still going');
  assert.equal(line('fix-check', { result: 'still going', stillAbnormal: ['checkout latency_ms', 'cart latency_ms'] }).split(' · ')[2],
    'Fix check: the outage was still going (checkout latency_ms, cart latency_ms)');
  assert.equal(line('signoff', { by: 'Ana Lee', reason: 'Rolled back by hand.' }).split(' · ')[2], 'Signed off without the fix check by Ana Lee: Rolled back by hand.');
  assert.equal(line('signoff', { by: null, reason: 'Rolled back by hand.' }).split(' · ')[2], 'Signed off without the fix check by someone: Rolled back by hand.');
  assert.equal(line('resolve-gate', { decision: 'pass' }).split(' · ')[2], 'Resolve gate: let it be resolved');
  assert.equal(line('resolve-gate', { decision: 'refuse' }).split(' · ')[2], 'Resolve gate: kept it open');
  assert.equal(line('deploy-guard', { decision: 'held', service: 'checkout', commit: 'abc1234' }).split(' · ')[2],
    'Deploy guard: held a deploy of checkout (commit abc1234)');
  assert.equal(line('deploy-guard', { decision: 'held', service: 'checkout', commit: null }).split(' · ')[2], 'Deploy guard: held a deploy of checkout');
  assert.equal(line('deploy-guard', { decision: 'clear', service: 'checkout', commit: null }).split(' · ')[2],
    'Deploy guard: cleared a deploy of checkout, no longer held by this incident');
  assert.equal(line('something new', {}).split(' · ')[2], 'something new');
});

test('an entry changed by hand into another shape is still one line, never an error', () => {
  assert.equal(entryLine(null), 'Missing');
  assert.equal(entryLine('text'), 'Missing');
  assert.equal(entryLine({ seq: 2, at: 'when', type: 'verdict', data: { cited: 'c1', checks: 7 } }), '#2 · no time · verdict');
  assert.equal(entryLine({ seq: 2, at: 9e15, type: 'fix-check', data: { result: 'partly' } }), '#2 · no time · fix-check');
  assert.equal(entryLine({ seq: 5, at: 0, type: 42 }), '#5 · 1970-01-01 00:00:00 UTC · 42');
});
