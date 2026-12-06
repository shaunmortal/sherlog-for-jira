// Check an incident's record outside Jira, with Node alone: the sherlog-record/1 file "Export the record" attaches to
// the incident, against the public key from Sherlog settings. The check is the app's own (src/record-chain.js): each
// entry's number, its link to the one before (the SHA-256 of that entry's canonical JSON) and its Ed25519 signature
// over its own. Nothing is fetched, and no private key is needed or read.
//
//   node scripts/verify-record.mjs FILE --key PUBLIC_KEY            the key as Sherlog settings show it (base64)
//   node scripts/verify-record.mjs FILE --key PUBLIC_KEY --head HASH
//
// --head: the chain head a post-incident review printed. It must be the hash of one of this record's entries: entries
// may have been added since, but none up to it changed or dropped. Without --key the file's own key is used, and the
// output says to compare its fingerprint with the one in settings: a file re-signed with another key checks out
// against its own. Exit 0 when the record is intact, 1 when it is not, 2 when the file or the key cannot be read.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { verifyChain } from '../src/record-chain.js';
import { entryLine, recordWords } from '../src/record-words.js';

const FORMAT = 'sherlog-record/1';
const USAGE = 'usage: node scripts/verify-record.mjs FILE [--key PUBLIC_KEY] [--head HASH]';

/** What the check says, line by line, and the exit code. */
function check(doc, key, head) {
  if (doc?.format !== FORMAT || !Array.isArray(doc.entries)) return { code: 2, lines: [`Not a ${FORMAT} file.`] };
  const lines = key ? [] : [`No --key given: checked with the key in the file, ${doc.fingerprint}. Compare it with the fingerprint in Sherlog settings.`];
  const result = verifyChain(doc.entries, key ?? doc.publicKey, doc.issue);
  lines.push(`${doc.issue}: ${recordWords(result)}`);
  if (!result.ok) return { code: 1, lines };
  lines.push(`Chain head: ${result.head}`, ...doc.entries.map(entryLine));
  if (head === undefined) return { code: 0, lines };
  const at = result.hashes.indexOf(head.trim().toLowerCase());
  if (at < 0) return { code: 1, lines: [...lines, 'The chain head given is not in this record: an entry up to it was changed or dropped.'] };
  return { code: 0, lines: [...lines, `The chain head given is entry ${at + 1} of ${result.count}: nothing up to it was changed or dropped.`] };
}

function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { key: { type: 'string' }, head: { type: 'string' } } });
  } catch (err) {
    return { code: 2, lines: [err.message, USAGE] };
  }
  const { positionals: [file], values } = parsed;
  if (!file) return { code: 2, lines: [USAGE] };
  let doc;
  try {
    doc = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    return { code: 2, lines: [`Could not read ${file}: ${err.message}`] };
  }
  try {
    return check(doc, values.key ?? null, values.head);
  } catch (err) {
    return { code: 2, lines: [err.message] }; // a key that is not an Ed25519 public key
  }
}

const { code, lines } = main(process.argv.slice(2));
(code === 2 ? console.error : console.log)(lines.join('\n'));
process.exitCode = code;
