// The incident record: each decisive step on an incident (an investigation started, its verdict, the rollback
// request, the fix check, a sign-off without it, the resolve gate's and the deploy guard's decisions) appended to a
// hash-chained log in the app's own storage, each entry signed with the site's Ed25519 key (the chain itself, in
// plain code: src/record-chain.js). One entry per storage key, `record:<issue>:<seq>`, at most MAX_ENTRIES an
// incident and MAX_ENTRY_BYTES an entry; the incident's row in the `record-heads` entity (manifest.yml) holds the last
// entry's number and hash. An entry and its head are written in one transaction, conditioned on the head still being
// the one read (as the site's count in src/start.js is), so two appends at once never claim the same number: the one
// that loses reads the new head and tries again.
// The private key is a Forge secret, made on first use and never sent to a page; its public half is kept plainly and
// shown in settings. Nothing leaves Atlassian: the record is exported only as an attachment on the incident. Writing
// the record never changes what the step it records decides: a failure is logged (note).
import { createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import api, { route } from '@forge/api';
import { Filter, FilterConditions, kvs } from '@forge/kvs';
import { GENESIS, canonical, fingerprintOf, hashOf, signedEntry, verifyChain } from './record-chain.js';
import { recordWords } from './record-words.js';
import { sureWords } from './calibration.js';
import { checksOf } from './frontend/verdict-words.js';
import { slices } from './dashboard-page.js';
import { attachmentForm, forEditors, issueKeyOf } from './shared.js';

/** The custom entity with one row per incident: {seq, hash} of its last entry, and `guard`, the deploy guard's last
    decision on it. */
export const HEADS = 'record-heads';
// the name the private key is kept under in Forge's secret storage, not the key, which is made at random on first use
// nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
export const SIGNING_KEY = 'record-signing-key';
export const PUBLIC_KEY = 'record-public-key';
export const FORMAT = 'sherlog-record/1';
export const MAX_ENTRIES = 200; // a run's steps take a handful; the guard records a change of mind, not every ask
export const MAX_ENTRY_BYTES = 4096; // the longest entry, a sign-off with its 500-character reason, takes a third
export const MAX_SAID = 300; // characters of an error or a refusal kept in an entry
const APPEND_TRIES = 8; // appends to one incident in the same instant: a gate, a guard and a fix check at most
const BATCH = 25; // the most keys Forge's storage reads in one batch
const EMPTY = { seq: 0, hash: GENESIS };
const UNREADABLE = 'Sherlog could not read the record just now. Try again in a minute.';

export const entryKey = (issueKey, seq) => `record:${issueKey}:${seq}`;
const der = (key, type) => key.export({ format: 'der', type }).toString('base64');

/** The site's signing key, {privateKey (a KeyObject), publicKey (base64 SPKI)}: made on first use and kept as a Forge
    secret. Two first uses at once keep one key: the secret is written only if none exists, and both sign with it. */
export async function siteKey() {
  let kept = await kvs.getSecret(SIGNING_KEY);
  if (!kept) {
    const made = der(generateKeyPairSync('ed25519').privateKey, 'pkcs8');
    const refused = await kvs.setSecret(SIGNING_KEY, made, { keyPolicy: 'FAIL_IF_EXISTS' }).catch((err) => err);
    kept = await kvs.getSecret(SIGNING_KEY); // this one, or the one another first use kept first
    if (!kept) throw refused;
  }
  const privateKey = createPrivateKey({ key: Buffer.from(kept, 'base64'), format: 'der', type: 'pkcs8' });
  return { privateKey, publicKey: der(createPublicKey(privateKey), 'spki') };
}

/** The site's public key as kept plainly, {publicKey, fingerprint}: from the signing key (made then, if need be) the
    first time it is asked for. */
export async function sitePublicKey() {
  const kept = await kvs.get(PUBLIC_KEY);
  if (kept?.publicKey) return kept;
  const { publicKey } = await siteKey();
  const plain = { publicKey, fingerprint: fingerprintOf(publicKey) };
  await kvs.set(PUBLIC_KEY, plain);
  return plain;
}

/** The incident's head row made at {0, GENESIS} before its first entry, only if it does not exist (so two first
    appends make one): every append is then the same conditional write. */
async function firstHead(issueKey) {
  const refused = await kvs.entity(HEADS).set(issueKey, EMPTY, { keyPolicy: 'FAIL_IF_EXISTS' }).catch((err) => err);
  const head = await kvs.entity(HEADS).get(issueKey); // this one, or the one another first append made first
  if (!head) throw refused;
  return head;
}

/** Append an entry of `type` with `data` to the incident's record, signed: the entry, or null when `skip(head)` said
    not to (the deploy guard's way to record a change of mind only). `mark` is kept on the head row with it. Throws
    when the record is full, an entry is too large, or storage refuses every try.
    @param {string} issueKey @param {string} type @param {Record<string, any>} data
    @param {{ skip?: (head: any) => boolean, mark?: Record<string, any> }} [options] */
export async function append(issueKey, type, data, { skip = null, mark = {} } = {}) {
  let key;
  let failure;
  for (let tries = 0; tries < APPEND_TRIES; tries += 1) {
    const kept = await kvs.entity(HEADS).get(issueKey);
    if (skip?.(kept ?? EMPTY)) return null;
    const head = kept ?? (await firstHead(issueKey));
    key ??= await siteKey();
    const { privateKey, publicKey } = key;
    if (head.seq >= MAX_ENTRIES) throw new Error(`the record of ${issueKey} is full: ${MAX_ENTRIES} entries`);
    const entry = signedEntry({ issue: issueKey, type, data, at: Date.now() }, head, privateKey, publicKey);
    const size = Buffer.byteLength(canonical(entry));
    if (size > MAX_ENTRY_BYTES) throw new Error(`a ${type} entry of ${size} bytes is over ${MAX_ENTRY_BYTES}`);
    /** @type {Filter<typeof head>} */
    const unchanged = new Filter();
    try {
      await kvs.transact()
        .set(entryKey(issueKey, entry.seq), entry)
        .set(issueKey, { ...head, ...mark, seq: entry.seq, hash: hashOf(entry) },
          { entityName: HEADS, conditions: unchanged.and('seq', FilterConditions.equalTo(head.seq)) })
        .execute();
      return entry;
    } catch (err) { // another append took this number first (Forge documents no code for that): read the head again
      failure = err;
    }
  }
  throw failure;
}

/** Append, and never fail the step it records: a failure is logged, and the step goes on. */
export const note = (issueKey, type, data, options = undefined) => append(issueKey, type, data, options).catch((err) => {
  console.error(`sherlog record: the ${type} entry of ${issueKey} was not written`, err);
  return null;
});

/** A run's verdict as its entry holds it: the answer, or the first suspect of a hand-over, or that nothing stood out;
    how sure, in words; the calls cited for it; and each check, passed (true), failed (false) or a fact (null). */
export function verdictData(run) {
  const v = run.verdict ?? {};
  const top = v.causes?.[0];
  return { requestId: run.requestId, kind: run.kind, answer: v.answer ?? null,
    ...(v.answer ? { band: sureWords(top?.confidence) } : { firstSuspect: top?.service ?? null }), ...(v.nothing ? { nothing: true } : {}),
    cited: top?.evidence ?? [], checks: checksOf(run).map((c) => ({ check: c.label, passed: c.ok })) };
}

/** Words cut to what an entry keeps. */
export const said = (text) => String(text ?? '').slice(0, MAX_SAID);

/** The incident's entries in order, read through its head row: an entry that is not there is null, for the check to
    name. An entry storage could not read throws: that is not a missing entry. */
export async function readRecord(issueKey) {
  const head = await kvs.entity(HEADS).get(issueKey);
  const keys = Array.from({ length: head?.seq ?? 0 }, (_, i) => entryKey(issueKey, i + 1));
  const read = await Promise.all(slices(keys, BATCH).map((part) => kvs.batchGet(part.map((key) => ({ key })))));
  const failed = read.flatMap((r) => r.failedKeys);
  if (failed.length) throw new Error(`${failed.length} entries of the record of ${issueKey} could not be read`);
  const found = new Map(read.flatMap((r) => r.successfulKeys).map((r) => [r.key, r.value]));
  return keys.map((key) => found.get(key) ?? null);
}

/** The incident's record checked: its entries, the site's public key (null with no entry), and the check's answer
    ({ok, count, head, fingerprint} or {ok: false, count, entry, why, fingerprint}) with its words.
    @typedef {{ ok: boolean, count: number, head?: string, entry?: number, why?: string, fingerprint?: string, words: string }} RecordCheck
    @returns {Promise<{ entries: any[], key: { publicKey: string, fingerprint: string } | null, check: RecordCheck }>} */
export async function checkedRecord(issueKey) {
  const entries = await readRecord(issueKey);
  const key = entries.length ? await sitePublicKey() : null;
  const { hashes, ...result } = key ? verifyChain(entries, key.publicKey, issueKey) : { ok: true, count: 0 };
  return { entries, key, check: { ...result, words: recordWords(result) } };
}

/** The record as a sherlog-record/1 file attached to the incident, as the person asking: everything an auditor needs
    to check it outside Jira (scripts/verify-record.mjs) but the public key they should take from Sherlog settings. */
async function exportRecord(issueKey) {
  const { entries, key, check } = await checkedRecord(issueKey);
  if (!entries.length) return { error: recordWords(check) };
  const now = new Date();
  const name = `sherlog-record-${issueKey}-${now.toISOString().slice(0, 19).replace(/[-:]/g, '')}Z.json`;
  const doc = { format: FORMAT, issue: issueKey, exportedAt: now.toISOString(), publicKey: key.publicKey, fingerprint: key.fingerprint,
    head: check.head ?? null, check: check.words, entries };
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/attachments`, { method: 'POST', ...attachmentForm(doc, name) });
  if (!res.ok) {
    return { error: res.status === 403 ? `Jira refused the file: attaching it needs the Create attachments permission on ${issueKey}.`
      : `Jira refused the file (${res.status}). Try again in a minute.` };
  }
  return { attached: name, words: check.words };
}

/** The panel's 'record:check' and 'record:export', and settings' 'record:key'. */
export function defineRecord(resolver) {
  resolver.define('record:check', async ({ context }) => {
    try {
      return (await checkedRecord(issueKeyOf(context))).check;
    } catch (err) {
      console.error('sherlog record check failed', err);
      return { error: UNREADABLE };
    }
  });
  resolver.define('record:export', forEditors('error', async ({ context }) => {
    try {
      return await exportRecord(issueKeyOf(context));
    } catch (err) {
      console.error('sherlog record export failed', err);
      return { error: UNREADABLE };
    }
  }));
  resolver.define('record:key', async () => {
    try {
      return await sitePublicKey();
    } catch (err) {
      console.error('sherlog record key not read', err);
      return { error: "Sherlog could not read this site's signing key just now. Try again in a minute." };
    }
  });
}
