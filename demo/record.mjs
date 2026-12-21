// Writes demo/replies.json, Claude's replies for the browser demo, from a Forge log on standard input. The log is that
// of a development build of this app that ran each bundled outage on Atlassian-hosted Claude and, in src/consumer.js,
// logged every reply as `REC <SHA-256 of the request> <part>/<parts> <base64 of its choices and usage>`. The app as
// shipped logs no reply.
//   forge logs -e development --since 1h -n 1000 | node demo/record.mjs 2026-12-21
import { readFileSync, writeFileSync } from 'node:fs';

const [recorded] = process.argv.slice(2);
if (!/^\d{4}-\d{2}-\d{2}$/.test(recorded ?? '')) throw new Error('usage: record.mjs YYYY-MM-DD < log');

const parts = {};
for (const [, hash, i, n, body] of readFileSync(0, 'utf8').matchAll(/REC ([0-9a-f]{64}) (\d+)\/(\d+) ([A-Za-z0-9+/=]+)/g)) {
  parts[hash] ??= Array.from({ length: Number(n) }, () => null);
  parts[hash][i - 1] = body;
}
const replies = Object.fromEntries(Object.entries(parts).sort(([a], [b]) => (a < b ? -1 : 1)).map(([hash, bodies]) => {
  if (bodies.includes(null)) throw new Error(`the log lacks part ${bodies.indexOf(null) + 1} of the reply to ${hash}`);
  return [hash, JSON.parse(Buffer.from(bodies.join(''), 'base64').toString('utf8'))];
}));
if (!Object.keys(replies).length) throw new Error('the log holds no reply');
writeFileSync(new URL('./replies.json', import.meta.url), `${JSON.stringify({ recorded, replies }, null, 1)}\n`);
console.log(`${Object.keys(replies).length} replies kept.`);
