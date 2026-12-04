// The client for Sherlog's public API, one behaviour at a time: where it calls, what it sends as whom, each endpoint's
// method, path and body, and every way an answer can come back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeClient, SherlogError } from '../src/sherlog.js';

/** A fetch that always answers `status` with the text `text`, recording each request. */
function answering(status, text) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, ...init });
    return { ok: status < 400, status, text: async () => text };
  };
  return { fetch, calls };
}
const BASE = 'https://s.example';

// --- where and as whom ----------------------------------------------------------------------------------------

test("with no base given, calls go to Sherlog's public address", async () => {
  const { fetch, calls } = answering(200, '{}');

  await makeClient({ fetch }).meta();

  assert.equal(calls[0].url, 'https://sherlog-jade.vercel.app/api/meta');
});

test('a call with the key and the site sends both, and says it speaks JSON', async () => {
  const { fetch, calls } = answering(200, '{}');

  await makeClient({ fetch, base: BASE, key: 'k', site: 'cloud-1' }).meta();

  assert.deepEqual(calls[0].headers, { 'content-type': 'application/json', 'x-sherlog-key': 'k', 'x-sherlog-site': 'cloud-1' });
});

test('a key with no site sends no partner headers at all', async () => {
  const { fetch, calls } = answering(200, '{}');

  await makeClient({ fetch, base: BASE, key: 'k' }).meta();

  assert.deepEqual(calls[0].headers, { 'content-type': 'application/json' });
});

// --- each endpoint --------------------------------------------------------------------------------------------

test('meta is a GET of /api/meta with no body', async () => {
  const { fetch, calls } = answering(200, '{"models":[]}');

  const answer = await makeClient({ fetch, base: BASE }).meta();

  assert.deepEqual(answer, { models: [] });
  assert.deepEqual([calls[0].method, calls[0].url, calls[0].body], ['GET', `${BASE}/api/meta`, undefined]);
});

test('a drill is started by a POST, and can name its model', async () => {
  const { fetch, calls } = answering(200, '{}');

  await makeClient({ fetch, base: BASE }).startDrill('payments', 'latency', 'claude-opus-5-5');

  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].body), { service: 'payments', fault: 'latency', model: 'claude-opus-5-5' });
});

test('a Moriarty duel is started by a POST to /api/moriarty, on the auto route unless told otherwise', async () => {
  const { fetch, calls } = answering(200, '{}');

  await makeClient({ fetch, base: BASE }).startMoriarty();

  assert.deepEqual([calls[0].method, calls[0].url, calls[0].body], ['POST', `${BASE}/api/moriarty`, '{"model":"auto"}']);
});

test("a lab's events are read with a GET", async () => {
  const { fetch, calls } = answering(200, '{}');

  await makeClient({ fetch, base: BASE }).labEvents('lab-1', 0);

  assert.equal(calls[0].method, 'GET');
});

test("a lab's investigation is started by a POST of the lab to /api/chaos/investigate", async () => {
  const { fetch, calls } = answering(200, '{"started":true}');

  const answer = await makeClient({ fetch, base: BASE }).investigateLab('lab-1');

  assert.deepEqual(answer, { started: true });
  assert.deepEqual([calls[0].method, calls[0].url, calls[0].body], ['POST', `${BASE}/api/chaos/investigate`, '{"lab":"lab-1"}']);
});

test("a lab's agent events are read from a start index with a GET of /api/chaos/agent", async () => {
  const { fetch, calls } = answering(200, '{"events":[]}');

  const answer = await makeClient({ fetch, base: BASE }).labAgent('lab-1', 12);

  assert.deepEqual(answer, { events: [] });
  assert.deepEqual([calls[0].method, calls[0].url], ['GET', `${BASE}/api/chaos/agent?lab=lab-1&start=12`]);
});

test('a lab is judged by a POST of the lab to /api/chaos/judge', async () => {
  const { fetch, calls } = answering(200, '{"right":true}');

  const answer = await makeClient({ fetch, base: BASE }).judgeLab('lab-1');

  assert.deepEqual(answer, { right: true });
  assert.deepEqual([calls[0].method, calls[0].url, calls[0].body], ['POST', `${BASE}/api/chaos/judge`, '{"lab":"lab-1"}']);
});

test("the demo store's truth is read for a time with a GET of /demo/prometheus/truth", async () => {
  const { fetch, calls } = answering(200, '{"root":"cache"}');

  const answer = await makeClient({ fetch, base: BASE }).demoTruth(1700000000);

  assert.deepEqual(answer, { root: 'cache' });
  assert.deepEqual([calls[0].method, calls[0].url], ['GET', `${BASE}/demo/prometheus/truth?at=1700000000`]);
});

test('a fix is verified by a POST of the source, the end time and the service rolled back', async () => {
  const { fetch, calls } = answering(200, '{"cleared":true}');

  const answer = await makeClient({ fetch, base: BASE }).verifyFix({ url: 'https://prom.example' }, 1700000000, 'cache');

  assert.deepEqual(answer, { cleared: true });
  assert.deepEqual([calls[0].method, calls[0].url], ['POST', `${BASE}/api/sources/verify-fix`]);
  assert.deepEqual(JSON.parse(calls[0].body), { source: { url: 'https://prom.example' }, end: 1700000000, rolled_back: 'cache' });
});

// --- every way an answer comes back ---------------------------------------------------------------------------

test('an empty answer is null, not an error', async () => {
  const { fetch } = answering(200, '');

  assert.equal(await makeClient({ fetch, base: BASE }).meta(), null);
});

test('an answer that is not JSON is an error that says its status', async () => {
  const { fetch } = answering(502, '<html>Bad gateway</html>');

  await assert.rejects(makeClient({ fetch, base: BASE }).meta(),
    (err) => err instanceof SherlogError && err.message === 'Sherlog answered 502 with something that is not JSON.');
});

test('a refusal with no detail says only its status', async () => {
  const { fetch } = answering(500, '{"error":"boom"}');

  await assert.rejects(makeClient({ fetch, base: BASE }).meta(), { message: 'Sherlog answered 500.' });
});

test('a detail that is not text is not shown to the person', async () => {
  const { fetch } = answering(422, '{"detail":[{"loc":["body","lab"],"msg":"field required"}]}');

  await assert.rejects(makeClient({ fetch, base: BASE }).meta(), { message: 'Sherlog answered 422.' });
});

test('a refusal with an empty body still says its status', async () => {
  const { fetch } = answering(503, '');

  await assert.rejects(makeClient({ fetch, base: BASE }).meta(), (err) => err instanceof SherlogError && err.message === 'Sherlog answered 503.');
});
