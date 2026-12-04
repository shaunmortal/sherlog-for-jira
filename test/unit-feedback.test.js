// The team's word on a verdict, one behaviour at a time: each refusal in its exact words, what is kept of a named
// cause, and each line the panel and Rovo read back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanFeedback, feedbackLine } from '../src/feedback.js';

const DONE = { phase: 'done' };

test('feedback on an issue with no run is refused: there is no finished verdict yet', () => {
  assert.throws(() => cleanFeedback({ right: true }, undefined), { message: 'There is no finished verdict on this issue to review yet.' });
});

test('feedback that does not say right or wrong is asked to', () => {
  assert.throws(() => cleanFeedback({ cause: 'payments' }, DONE), { message: 'Say whether Sherlog was right.' });
});

test('no feedback at all is asked the same question, not crashed on', () => {
  assert.throws(() => cleanFeedback(undefined, DONE), { message: 'Say whether Sherlog was right.' });
});

test('a real cause of exactly 80 characters is kept whole', () => {
  const cause = 'c'.repeat(80);

  assert.equal(cleanFeedback({ right: false, cause }, DONE).cause, cause);
});

test('a longer cause keeps its first 80 characters', () => {
  const cause = `${'a'.repeat(80)}b`;

  assert.equal(cleanFeedback({ right: false, cause }, DONE).cause, 'a'.repeat(80));
});

test('spaces around a cause are dropped before it is measured', () => {
  const cause = `   ${'a'.repeat(80)}   `;

  assert.equal(cleanFeedback({ right: false, cause }, DONE).cause, 'a'.repeat(80));
});

test('a cause of only spaces is no cause', () => {
  assert.deepEqual(cleanFeedback({ right: false, cause: '   ' }, DONE), { right: false, cause: null });
});

test('a cause that is not text is kept as text', () => {
  assert.equal(cleanFeedback({ right: false, cause: 503 }, DONE).cause, '503');
});

test('a confirmed verdict reads as confirmed by the team', () => {
  assert.equal(feedbackLine({ right: true, cause: null }), 'The team confirmed this verdict.');
});

test('a verdict marked wrong with a cause names the real cause', () => {
  assert.equal(feedbackLine({ right: false, cause: 'payments' }), 'The team marked this verdict wrong: the real cause was payments.');
});

test('a verdict marked wrong with no cause says only that', () => {
  assert.equal(feedbackLine({ right: false, cause: null }), 'The team marked this verdict wrong.');
});
