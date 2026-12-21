// Node's Buffer in the browser demo, as far as the app uses it: text, base64 and hex, in and out.
const READ = {
  utf8: (text) => new TextEncoder().encode(text),
  base64: (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)),
  hex: (text) => Uint8Array.from(text.match(/../g) ?? [], (h) => parseInt(h, 16)),
};
export class Buffer extends Uint8Array {
  static from(value, encoding = 'utf8') {
    return super.from(typeof value === 'string' ? READ[encoding](value) : value);
  }

  static concat(parts) {
    return Buffer.from(parts.flatMap((p) => [...p]));
  }

  static byteLength(text) {
    return READ.utf8(text).length;
  }

  toString(encoding = 'utf8') {
    if (encoding === 'hex') return Array.from(this, (b) => b.toString(16).padStart(2, '0')).join('');
    if (encoding === 'base64') return btoa(Array.from(this, (b) => String.fromCharCode(b)).join(''));
    return new TextDecoder().decode(this);
  }
}
