import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient, SherlogError } from '../src/sherlog.js';

function fakeFetch(status, body) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, ...init });
    return { ok: status < 400, status, text: async () => JSON.stringify(body) };
  };
  return { fetch, calls };
}

test('a trusted call names its site so each Jira site gets its own limits', async () => {
  const { fetch, calls } = fakeFetch(200, { lab: 't' });
  const client = makeClient({ fetch, base: 'https://s.example', key: 'k', site: 'cloud-1' });
  assert.deepEqual(await client.startDrill('payments', 'latency'), { lab: 't' });
  assert.equal(calls[0].url, 'https://s.example/api/chaos');
  assert.equal(calls[0].headers['x-sherlog-site'], 'cloud-1');
  assert.deepEqual(JSON.parse(calls[0].body), { service: 'payments', fault: 'latency', model: 'auto' });
});

test('without the key no partner headers are sent, and query values are encoded', async () => {
  const { fetch, calls } = fakeFetch(200, { events: [], next: 0 });
  await makeClient({ fetch, base: 'https://s.example', site: 'cloud-1' }).labEvents('a.b=c', 3);
  assert.equal(calls[0].headers['x-sherlog-key'], undefined);
  assert.equal(calls[0].url, 'https://s.example/api/chaos/events?lab=a.b%3Dc&start=3');
});

test("Sherlog's refusal reaches the person as its own words", async () => {
  const { fetch } = fakeFetch(429, { detail: 'Today\'s live runs are used up.' });
  await assert.rejects(makeClient({ fetch }).startMoriarty(), (e) => e instanceof SherlogError && /used up/.test(e.message));
});

test('the sample outage comes from Sherlog\'s own site', async () => {
  const { fetch, calls } = fakeFetch(200, { format: 'sherlog-incident/1' });
  const doc = await makeClient({ fetch, base: 'https://s.example' }).sample();
  assert.equal(doc.format, 'sherlog-incident/1');
  assert.equal(calls[0].url, 'https://s.example/static/samples/checkout-outage.json');
  assert.equal(calls[0].method, 'GET');
});
