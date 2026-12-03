import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanFeedback, feedbackLine } from '../src/feedback.js';
import { toText } from '../src/report.js';

const DONE = { kind: 'sample', phase: 'done', verdict: { answer: 'cache', causes: [{ service: 'cache', confidence: 0.85 }] } };

test("the team's word is kept only on a finished verdict, as a yes or a no with the real cause", () => {
  assert.deepEqual(cleanFeedback({ right: true, cause: 'ignored' }, DONE), { right: true, cause: null });
  assert.deepEqual(cleanFeedback({ right: false, cause: '  payments  ' }, DONE), { right: false, cause: 'payments' });
  assert.deepEqual(cleanFeedback({ right: false }, DONE), { right: false, cause: null });
  assert.throws(() => cleanFeedback({ right: 'yes' }, DONE), /right/);
  assert.throws(() => cleanFeedback({ right: true }, { phase: 'investigating' }), /finished/);
  assert.throws(() => cleanFeedback({ right: true }, null), /finished/);
});

test('a long cause is cut short, and Rovo reads what the team said', () => {
  assert.equal(cleanFeedback({ right: false, cause: 'x'.repeat(500) }, DONE).cause.length, 80);
  assert.equal(feedbackLine(null), null);
  assert.match(feedbackLine({ right: true }), /confirmed/);
  assert.match(feedbackLine({ right: false, cause: 'payments' }), /wrong.*payments/);
  assert.match(toText({ ...DONE, feedback: { right: false, cause: 'payments' } }), /real cause was payments/);
});
