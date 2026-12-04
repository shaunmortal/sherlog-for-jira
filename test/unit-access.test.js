// issueFor, one behaviour at a time: what it asks Jira, each refusal in its exact words, and which key it hands back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { issueFor } from '../src/access.js';

const seen = (body) => async () => ({ ok: true, status: 200, json: async () => body });

test('with no issue key the person is told to open the incident or give its key', async () => {
  const { refusal } = await issueFor(undefined, seen({}));

  assert.equal(refusal, 'Open the incident in Jira, or give its issue key.');
});

test('an empty issue key is refused without asking Jira anything', async () => {
  let asked = 0;
  const requestAsUser = async () => { asked += 1; return { ok: true, json: async () => ({}) }; };

  const answer = await issueFor('', requestAsUser);

  assert.equal(asked, 0);
  assert.equal(answer.issueKey, undefined);
});

test('Jira is asked, as the user, about exactly the key that was given', async () => {
  const asked = [];
  const requestAsUser = async (key) => { asked.push(key); return { ok: true, json: async () => ({ key }) }; };

  await issueFor('INC-7', requestAsUser);

  assert.deepEqual(asked, ['INC-7']);
});

test('an issue the user cannot see is refused without saying whether it exists', async () => {
  const hidden = async () => ({ ok: false, status: 403, json: async () => ({ key: 'SEC-9' }) });

  assert.deepEqual(await issueFor('SEC-9', hidden), { refusal: "You can't see SEC-9 in Jira, or it doesn't exist." });
});

test('a check that fails names the issue and says to try again in a minute', async (t) => {
  t.mock.method(console, 'error', () => {});
  const broken = async () => { throw new Error('no user token'); };

  assert.deepEqual(await issueFor('INC-1', broken), { refusal: 'Sherlog could not check your access to INC-1. Try again in a minute.' });
});

test('a check that fails is logged with its error, not swallowed', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const failure = new Error('no user token');

  await issueFor('INC-1', async () => { throw failure; });

  assert.deepEqual(logged.mock.calls[0].arguments, ['sherlog access check failed', failure]);
});

test('the given key stands when Jira answers without a key', async () => {
  assert.deepEqual(await issueFor('INC-1', seen({})), { issueKey: 'INC-1' });
});

test('the given key stands when Jira answers with an empty body', async () => {
  assert.deepEqual(await issueFor('INC-1', seen(null)), { issueKey: 'INC-1' });
});
