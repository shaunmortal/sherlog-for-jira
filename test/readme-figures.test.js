// Every accuracy figure in the README, and the calibration the verdicts quote, recomputed from the committed records
// in eval/records: if a figure drifts from its records, this fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { figures, load } from '../eval/score.mjs';
import { BANDS } from '../src/calibration.js';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
const f = figures();
const says = (text) => assert.ok(readme.includes(text), `the README should say "${text}"`);

test('the README accuracy table is what the records give', () => {
  says(`| **${f.re2.sherlog.pct}%** |`);
  says(`Sherlog's own no-AI rule, same inputs: ${f.re2.noAiRule.pct}%`);
  says(`| **${f.opsLite.sherlog.pct}%** |`);
  says(`n-sigma on the same inputs: ${f.opsLite.nsigma.pct}%`);
  says(`| **${f.rcabench.sherlog.pct}%** |`);
  says(`n-sigma on the same inputs: ${f.rcabench.nsigma.pct}%`);
  says(`| **${f.bank.sherlog.pct}%** | No-AI rule ${f.bank.noAiRule.pct}%`);
  says(`| **${f.isp.sherlog.pct}%** | No-AI rule ${f.isp.noAiRule.pct}%`);
  assert.equal(f.re2.sherlog.n, 252);
  assert.equal(f.opsLite.sherlog.n, 261);
  assert.equal(f.rcabench.sherlog.n, 152);
});

test('the README claims about answers, hand-overs and the general agent are what the records give', () => {
  says(`it answered ${f.re2.answered}, and ${f.re2.rightWhenAnswered} were right`);
  says(`handed the other ${f.re2.sherlog.n - f.re2.answered} to a person`);
  says(`scored ${f.re2.generalAgent.pct}% on the 252 outages`);
  const { onlyA, onlyB, p } = f.re2.vsGeneralAgent;
  says(`wrong ${onlyA} times, and the reverse ${onlyB} times (p = ${p.toFixed(4)})`);
});

test('the calibration the verdicts quote is what the records give', () => {
  const { high, mid, low } = f.re2.bands;
  assert.deepEqual(BANDS.map((b) => [b.right, b.of]), [high, mid, low]);
});

test('the README says where the hand-overs came from, as the records do', () => {
  const handed = load('re2-sherlog.jsonl').filter((r) => r.escalation);
  const confidence = handed.filter((r) => /^confidence \d+% is below 80%/.test(r.escalation)).length;
  says(`Of the ${handed.length} hand-overs on the 252 outages, ${confidence} came from the confidence rule and ${handed.length - confidence} from the citation check`);
});
