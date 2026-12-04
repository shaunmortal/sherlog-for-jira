// The engine of record's 1,100 recorded simulator investigations (runs/bench*.jsonl there: Claude Opus, Sonnet and
// Haiku, two open-weights models, the one-prompt and no-logs ablations, plain and with a decoy), each replayed
// through this engine at no cost: the same document, the same tool calls in the same order, the same submitted
// suspects. Each must show the same services abnormal call by call, word every tool result exactly as the engine of
// record words it for that document (compared by hash, `text_sha`), and end in the recorded answer or hand-over
// with the same suspects accepted (eval/recorded.mjs holds the checks and the one allowance).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { assertReplays, fixture, records } from '../eval/recorded.mjs';

const docs = fixture('sim-docs-176.json.gz');
const SHA_CHARS = 16;

for (const record of records('sim-runs.jsonl.gz')) {
  const outcome = record.answer ? `the answer ${record.answer}` : `a hand-over (${record.escalation})`;
  test(`sim ${record.variant} ${record.id}: the recorded run (${record.tools.length} tool calls) replays to ${outcome}`, async () => {
    const made = await assertReplays(record, docs[record.id]);
    const said = createHash('sha256').update(made.map((call) => call.text).join('\n')).digest('hex').slice(0, SHA_CHARS);
    assert.equal(said, record.text_sha, 'the text of the tool results');
  });
}
