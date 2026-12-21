// Claude very sure of a service its evidence does not show: the run is handed to a person, and nothing the app says
// passes that sureness on, sends the person to that service, or keeps the drafts written about it.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { HANDED, PANEL_OPENS, answer, openPage } from './ui-render.js';
import { headline, toAdf, toText } from '../src/report.js';
import { RULES_FIRST, UNPROVEN_RECORD, decisionOf, glanceLine, rulesInstead, sureFor } from '../src/frontend/verdict-words.js';
import { summarizeVerdict } from '../src/run.js';

const FAILED_CHECK = 'top suspect failed verification (none of c1 shows email abnormal)';
const CAUSE = { service: 'email', confidence: 0.99, verified: false, reason: 'email broke first', evidence: ['c1'] };
const verdict = summarizeVerdict({ answer: null, escalation: FAILED_CHECK, causes: [CAUSE], ticket_note: 'email did it', customer_update: 'Email is down.', update_flags: ['x'] });
const FIRST = { by: 'graph', suspects: [{ service: 'cache', metric: 'latency_ms', normal: 2, now: 400 }] };
const RUN = { ...HANDED, kind: 'monitoring', firstLook: FIRST, verdict };
const words = (node) => (node.text ?? '') + (node.content ?? []).map(words).join('');

test('no drafts are kept for a suspect the code check rejected; a suspect it passed, and an answer, keep theirs', () => {
  assert.deepEqual(Object.keys(verdict), ['escalation', 'causes']);
  const kept = { ticket_note: 'n', customer_update: 'u' };
  assert.equal(summarizeVerdict({ ...kept, answer: null, causes: [{ ...CAUSE, verified: true }] }).ticket_note, 'n');
  assert.equal(summarizeVerdict({ ...kept, answer: 'email', causes: [CAUSE] }).customer_update, 'u');
  assert.equal(summarizeVerdict({ ...kept, causes: [] }).ticket_note, 'n');
});

test('the comment, Rovo and the glance start a person at the service plain rules put first, and say what Claude claimed', () => {
  const why = "the code check of the first suspect's evidence failed (none of c1 shows email abnormal)";
  assert.equal(headline(RUN), `Handed to a person: ${why}. Look at cache first: ${RULES_FIRST}. Claude named email: not proven (the model said 99%).`);
  for (const said of [words(toAdf(RUN)), toText(RUN)]) {
    assert.ok(said.includes(`Look at cache first: ${RULES_FIRST}. Claude named email: not proven (the model said 99%).`), said);
    assert.doesNotMatch(said, /very likely|times in/i);
  }
  const { sure, why: line } = decisionOf(RUN);
  assert.equal(sure, 'email: not proven');
  assert.equal(line, `The code check of the first suspect's evidence failed (none of c1 shows email abnormal). Look at cache first: ${RULES_FIRST}.`);
  assert.equal(glanceLine(RUN), line);
});

test('plain rules that name the same service, or none, or an answer that stands, change nothing', () => {
  assert.equal(rulesInstead(RUN), 'cache');
  const same = { ...RUN, firstLook: { ...FIRST, suspects: [{ service: 'email' }] } };
  assert.match(headline(same), /Look at email first: not proven \(the model said 99%\)\.$/);
  for (const run of [same, { ...RUN, firstLook: null }, { ...RUN, firstLook: { suspects: [] } }, { ...RUN, verdict: { ...verdict, answer: 'email' } }, { phase: 'done' },
    { ...RUN, verdict: { ...verdict, causes: [] } }, { ...RUN, verdict: { ...verdict, causes: [{ ...CAUSE, verified: true }] } }]) assert.equal(rulesInstead(run), null);
  assert.equal(sureFor(RUN, 0.5), 'unsure');
  assert.equal(sureFor(RUN, 0.8), 'not proven');
  assert.equal(sureFor({ ...RUN, verdict: { ...verdict, causes: [{ ...CAUSE, verified: true }] } }, 0.99), 'very likely');
});

test('the panel says why the sureness is not passed on, in place of its record', async () => {
  mock.timers.enable({ apis: ['setInterval'] });
  answer({ ...PANEL_OPENS, get: RUN, spaces: { spaces: [] }, 'signoff:get': { signoff: null } });
  const panel = await openPage('panel');
  assert.deepEqual(panel.decision(), ['Handed to a person', 'email: not proven']);
  await panel.click('Show how sure, and from what');
  assert.ok(panel.text().includes(UNPROVEN_RECORD));
  assert.doesNotMatch(panel.text(), /very likely|times in/i);
  mock.timers.reset();
});
