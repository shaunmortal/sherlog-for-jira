// The telemetry of the 252 recorded RCAEval RE2 outages, committed gzipped in eval/fixtures, one file per system
// (scripts/import-re2-docs.mjs writes them): each a sherlog-incident/1 document, as the engine of record read it.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

export const RE2_SYSTEMS = ['ob', 'ss', 'tt']; // Online Boutique, Sock Shop, Train Ticket

/** Every document by case id. */
export function re2Docs() {
  const read = (system) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/re2-docs-${system}.json.gz`, import.meta.url))).toString());
  return Object.assign({}, ...RE2_SYSTEMS.map(read));
}
