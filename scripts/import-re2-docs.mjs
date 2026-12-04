// Copy the telemetry of every recorded RCAEval RE2 run into eval/fixtures, gzipped, one file per system (Online
// Boutique, Sock Shop, Train Ticket): the documents the engine of record investigated, as sherlog-incident/1. The
// replay and parity tests read them. Run once per new record set:
//
//   node scripts/import-re2-docs.mjs [directory of converted documents, <case_id>.json]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { load } from '../eval/score.mjs';
import { RE2_SYSTEMS } from '../eval/re2-docs.mjs';

const DOCS = process.argv[2] || `${process.env.HOME}/sherlog-bench/w/converted`;
const OUT = new URL('../eval/fixtures/', import.meta.url).pathname;
const ids = load('re2-sherlog.jsonl').map((r) => r.case_id);

mkdirSync(OUT, { recursive: true });
let total = 0;
for (const system of RE2_SYSTEMS) {
  const mine = ids.filter((id) => id.startsWith(`re2-${system}-`));
  const docs = Object.fromEntries(mine.map((id) => [id, JSON.parse(readFileSync(`${DOCS}/${id}.json`, 'utf8'))]));
  const packed = gzipSync(JSON.stringify(docs), { level: 9 });
  writeFileSync(`${OUT}re2-docs-${system}.json.gz`, packed);
  total += packed.length;
  console.log(`re2-docs-${system}.json.gz: ${mine.length} documents, ${packed.length} bytes`);
}
console.log(`${ids.length} documents, ${total} bytes in ${OUT}`);
