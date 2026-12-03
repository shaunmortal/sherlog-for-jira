import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NO_ISSUE, issueFor } from '../src/access.js';

const answer = (status, body) => async () => ({ ok: status === 200, status, json: async () => body });

test('asks for an issue when none is given', async () => {
  assert.deepEqual(await issueFor(undefined, answer(200, {})), { refusal: NO_ISSUE });
});

test("uses Jira's own key for an issue the user can see", async () => {
  assert.deepEqual(await issueFor('inc-1', answer(200, { key: 'INC-1' })), { issueKey: 'INC-1' });
});

test('refuses an issue the user cannot see', async () => {
  const { issueKey, refusal } = await issueFor('SEC-9', answer(404, {}));
  assert.equal(issueKey, undefined);
  assert.match(refusal, /can't see SEC-9/);
});

test('refuses when the check itself fails', async () => {
  const { issueKey, refusal } = await issueFor('INC-1', async () => { throw new Error('no user token'); });
  assert.equal(issueKey, undefined);
  assert.match(refusal, /could not check/);
});
