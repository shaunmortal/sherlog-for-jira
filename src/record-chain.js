// The incident record's chain, in plain code with Node's own crypto and nothing of Forge's, so the same check runs in
// the app (src/record.js) and outside Jira (scripts/verify-record.mjs). Each entry is canonical JSON (keys sorted at
// every depth, no spaces, as RFC 8785 sorts them); `prev` is the SHA-256 of the entry before's canonical bytes (all
// zeros for the first), and `sig` is the site's Ed25519 signature over the entry's own canonical bytes. Both are
// computed over the entry without its `sig`.
import { createHash, createPublicKey, sign, verify } from 'node:crypto';

export const GENESIS = '0'.repeat(64);
const VERSION = 1;
const FINGERPRINT_HEX = 16; // 64 bits: enough for a person to tell two keys apart, never what is checked
const FINGERPRINT = /^[0-9a-f]{4}( [0-9a-f]{4}){3}$/;

/** The JSON text of `value` with every object's keys sorted, by UTF-16 code units, and no whitespace. A key whose
    value is undefined is left out and an undefined in an array is null, as JSON.stringify does; a number JSON cannot
    hold is refused. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map((v) => canonical(v ?? null)).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError(`${value} is not a finite number`);
  return JSON.stringify(value);
}

/** The bytes an entry's hash and signature are over: its canonical JSON without `sig`.
    @param {Record<string, any>} entry */
function bytesOf(entry) {
  const { sig, ...body } = entry;
  return Buffer.from(canonical(body));
}

/** The SHA-256 of an entry's canonical bytes, in hex: what the next entry's `prev` holds. */
export const hashOf = (entry) => createHash('sha256').update(bytesOf(entry)).digest('hex');

/** A public key's fingerprint, as a person compares it: the first 64 bits of the SHA-256 of its SPKI bytes,
    "3f9a 12bc 77d0 e4a1". */
export function fingerprintOf(publicKey) {
  const hex = createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex').slice(0, FINGERPRINT_HEX);
  return hex.match(/.{4}/g).join(' ');
}

/** The entry after `head` ({seq, hash}: the last entry's number and hash, {0, GENESIS} before the first), signed with
    `privateKey` (a KeyObject); `publicKey` is its public half, as base64 SPKI. */
export function signedEntry({ issue, type, data, at }, head, privateKey, publicKey) {
  const body = { v: VERSION, issue, seq: head.seq + 1, at, prev: head.hash, type, data, key: fingerprintOf(publicKey) };
  return { ...body, sig: sign(null, bytesOf(body), privateKey).toString('base64') };
}

/** The key a record is checked with, from its base64 SPKI; anything but an Ed25519 public key is refused. */
function keyOf(publicKey) {
  try {
    const key = createPublicKey({ key: Buffer.from(String(publicKey), 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType === 'ed25519') return key;
  } catch { // not a key at all: refused below, as a key of another kind is
  }
  throw new TypeError('The key given is not an Ed25519 public key (base64 SPKI).');
}

/** Whether the entry's signature holds under `key`; a signature of the wrong length, or not a string, does not. */
const signatureHolds = (entry, key) => typeof entry.sig === 'string' && verify(null, bytesOf(entry), key, Buffer.from(entry.sig, 'base64'));

/** Why entry `n` (from 1) fails, or null when it holds after `prev`, the hash of the entry before it. */
function failureOf(entry, n, prev, key, fingerprint, issue) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return 'it is missing';
  if (entry.seq !== n) return `it says it is entry ${entry.seq}: an entry before it was removed, or the entries were reordered`;
  if (issue && entry.issue !== issue) return `it belongs to ${entry.issue}, not ${issue}`;
  if (entry.prev !== prev) return `its link to entry ${n - 1} does not match: an entry before it was changed, removed or reordered`;
  if (signatureHolds(entry, key)) return null;
  // the key an entry names is signed with it, so it is said only once its signature fails under this one
  // FINGERPRINT is anchored with fixed counts, so it runs in time linear in its input: no backtracking to exploit
  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
  return entry.key !== fingerprint && FINGERPRINT.test(entry.key) ? `it was signed with the key ${entry.key}, not ${fingerprint}`
    : 'its signature does not verify with this key: it was changed after it was signed';
}

/** Every entry checked in order against `publicKey` (base64 SPKI): its number, its incident (when `issue` is given), its
    link to the entry before, and its signature. {ok: true, count, head, hashes, fingerprint}, `head` the last entry's
    hash (GENESIS when there is none) and `hashes` each entry's; or {ok: false, count, entry, why, fingerprint} for the
    first entry that fails. */
export function verifyChain(entries, publicKey, issue = null) {
  const key = keyOf(publicKey);
  const fingerprint = fingerprintOf(publicKey);
  const hashes = [];
  let prev = GENESIS;
  for (const [i, entry] of entries.entries()) {
    const why = failureOf(entry, i + 1, prev, key, fingerprint, issue);
    if (why) return { ok: false, count: entries.length, entry: i + 1, why, fingerprint };
    prev = hashOf(entry);
    hashes.push(prev);
  }
  return { ok: true, count: entries.length, head: prev, hashes, fingerprint };
}
