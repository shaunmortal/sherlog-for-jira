// RCAEval RE3, the 81 held-out test outages: each recorded auto run (Claude Haiku first, Opus when Haiku's answer
// did not stand) replayed through this engine at no cost, on the document it investigated. Every recorded call, the
// first model's included, must show the same services abnormal, and the run must end in the recorded answer or
// hand-over with the recorded blast radius (eval/recorded.mjs holds the checks and the one allowance).
import { test } from 'node:test';
import { assertReplays, fixture, records } from '../eval/recorded.mjs';

const docs = fixture('re3-docs-81.json.gz');

for (const record of records('re3-sherlog.jsonl')) {
  const outcome = record.answer ? `the answer ${record.answer}` : `a hand-over (${record.escalation})`;
  test(`${record.case_id}: the recorded run (${record.tools.length} tool calls) replays to ${outcome}`, async () => {
    await assertReplays(record, docs[record.case_id]);
  });
}
