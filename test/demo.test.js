// The browser demo's server side (demo/server.js: the app's own server code with stand-ins for Forge's modules, for
// Jira and for Claude), loaded in Node as the page loads it, on each bundled outage.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadServer } from '../demo/build.mjs';

let app;
before(async () => {
  app = await loadServer();
});

/** A demo incident filed and investigated: its key, and its finished run. */
async function investigated() {
  const { key } = await app.invoke('demo:create', { project: 'OPS' });
  for (;;) {
    const run = await app.invoke('get', null, key);
    if (['done', 'failed'].includes(run.phase)) return { key, run };
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
const recorded = JSON.parse(readFileSync(new URL('../demo/replies.json', import.meta.url), 'utf8'));

test("on every bundled outage Claude's recorded replies fit the app's requests, and the whole loop closes", async () => {
  app.answerWith(null, 0);
  for (const [i, root] of app.roots.entries()) {
    app.pick(i);
    const { key, run } = await investigated();
    assert.equal(run.phase, 'done', `${root}: ${run.error}`);
    assert.equal(run.verdict.answer, root);
    assert.equal(run.truth.root, root);
    const change = (await app.invoke('rollback', null, key)).key;
    await app.finish(change); // Jira tells the app, which checks the fix by itself
    const after = await app.invoke('get', null, key);
    assert.deepEqual([after.fixCheck.cleared, after.fixCheck.auto], [true, change]);
    const { spaces: [space] } = await app.invoke('spaces', null, key);
    assert.equal((await app.invoke('pir', { spaceId: space.id }, key)).url, `#page-${i + 1}`);
    const record = await app.invoke('record:check', null, key);
    assert.deepEqual([record.ok, record.count], [true, 4]);
  }
  assert.ok(Object.keys(recorded.replies).length >= app.roots.length * 2);
});

test('Claude made to blame a healthy service: both models are refused by the code check and a person decides', async () => {
  app.answerWith(app.blaming('email'), 0);
  app.pick(app.roots.indexOf('cache'));
  const { run } = await investigated();
  assert.equal(run.verdict.answer, undefined);
  assert.equal(run.verdict.escalation, 'top suspect failed verification (none of c1 shows email abnormal)');
  assert.equal(run.verdict.route.length, 2);
  assert.equal(run.firstLook.suspects[0].service, 'cache');
});

test('one entry of the record changed in storage: the check names it', async () => {
  app.answerWith(app.blaming('email'), 0);
  const { key } = await investigated();
  assert.equal((await app.invoke('record:check', null, key)).ok, true);
  app.tamper(key, 2);
  const found = await app.invoke('record:check', null, key);
  assert.deepEqual([found.ok, found.entry], [false, 2]);
  assert.match(found.words, /changed after it was signed/);
});

