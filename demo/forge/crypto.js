// 'node:crypto' in the browser demo, as far as the app uses it: SHA-256 and Ed25519 are @noble's, so the incident
// record is really hashed, signed and checked in the page, with a key made there.
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { Buffer } from './buffer.js';

// an Ed25519 key's fixed DER header, private (PKCS #8) and public (SPKI): the 32 bytes of the key follow it (RFC 8410)
const HEADER = { private: '302e020100300506032b657004220420', public: '302a300506032b6570032100' };
const SEED_BYTES = 32;
const keyObject = (type, bytes) => ({ type, bytes, asymmetricKeyType: 'ed25519',
  export: () => Buffer.concat([Buffer.from(HEADER[type], 'hex'), bytes]) });
const parsed = (type, der) => {
  const header = Buffer.from(HEADER[type], 'hex');
  if (der.length !== header.length + SEED_BYTES || header.some((b, i) => der[i] !== b)) throw new TypeError('not an Ed25519 key');
  return keyObject(type, der.slice(header.length));
};

export const randomBytes = (n) => Buffer.from(crypto.getRandomValues(new Uint8Array(n)));
export const randomUUID = () => crypto.randomUUID();
export const timingSafeEqual = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
export const generateKeyPairSync = () => ({ privateKey: keyObject('private', randomBytes(SEED_BYTES)) });
export const createPrivateKey = ({ key }) => parsed('private', key);
export const createPublicKey = (from) => (from.type === 'private' ? keyObject('public', Buffer.from(ed25519.getPublicKey(from.bytes))) : parsed('public', from.key));
export const sign = (_, bytes, key) => Buffer.from(ed25519.sign(bytes, key.bytes));
export const verify = (_, bytes, key, sig) => sig.length === 64 && ed25519.verify(sig, bytes, key.bytes);
export function createHash() {
  let all = Buffer.from('');
  return {
    update(part) { all = Buffer.concat([all, Buffer.from(part)]); return this; },
    digest(encoding) { const out = Buffer.from(sha256(all)); return encoding ? out.toString(encoding) : out; },
  };
}
