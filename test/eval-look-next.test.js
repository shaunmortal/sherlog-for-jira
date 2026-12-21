// Where the fix check points after a rollback that did not stop the outage (src/run.js lookNext), on the fix check's
// own fixtures: the figures the docs give, recomputed here (eval/look-next.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { demoChains, demoRows, figures, labChains, labRows, re2Rows } from '../eval/look-next.mjs';

const docs = ['README.md', 'docs/ACCURACY.md'].map((path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replace(/\s+/g, ' ')).join(' ');
const says = (text) => assert.ok(docs.includes(text), `the README or docs/ACCURACY.md should say "${text}"`);

test('after a real rollback of a wrong service, the fix check points at the culprit, and the docs give these figures', async () => {
  const lab = figures(await labRows());
  assert.deepEqual(lab, { wrong: { of: 10, cause: 10, another: 0, none: 0 }, right: { of: 11, another: 2 } });
  says(`after the ${lab.wrong.of} real rollbacks of a wrong service, it pointed at the culprit in ${lab.wrong.cause} of ${lab.wrong.of}`);
  says(`[${lab.wrong.cause} of ${lab.wrong.of} real wrong rollbacks]`);
  says(`after ${lab.right.another} of the ${lab.right.of} real fixes the check did not clear, it named the service whose memory was still up`);
  // the chain on the same real recordings: a wrong service rolled back first, then the culprit
  const real = labChains(await labRows());
  assert.deepEqual(real, { wrong: 10, pointed: 10, made: 9, cleared: 2, partly: 5, held: 2 });
  says(`the lab's ${real.wrong} outages where a wrong service was rolled back first: the check pointed at the culprit in ${real.pointed} of ${real.wrong}, and in ${real.made} the culprit was then rolled back for real`);
  says(`After those ${real.made} the check said verified in ${real.cleared}; in ${real.partly} it said the symptoms had stopped, with only the memory or CPU of the lab's decoy still up; in ${real.held} it said neither`);
  says(`rolled back next, for real, in ${real.made} of those ${real.wrong}: the check said verified after ${real.cleared} and symptoms stopped after ${real.partly}`);
  const demo = figures(await demoRows());
  assert.deepEqual(demo, { wrong: { of: 40, cause: 40, another: 0, none: 0 }, right: { of: 0, another: 0 } });
  says(`at the root in ${demo.wrong.cause} of ${demo.wrong.of}`);
  // the chain: each wrong rollback followed by the next request, for the service its check pointed at
  const chains = await demoChains();
  assert.deepEqual(chains, { wrong: 40, pointed: 40, stopped: 40 });
  says(`the rollback of the service it pointed at then stopped the outage in ${chains.stopped} of ${chains.wrong}`);
});

test("on RE2 with nothing fixed, the recorded run's first suspect taken as rolled back: the figures the docs give", async () => {
  const rows = await re2Rows();
  assert.equal(rows.length, 251); // one of the 252 recorded runs had no suspect
  const all = figures(rows);
  const named = figures(rows.filter((r) => r.named));
  assert.deepEqual(all, { wrong: { of: 29, cause: 15, another: 9, none: 5 }, right: { of: 222, another: 18 } });
  assert.deepEqual(named, { wrong: { of: 6, cause: 6, another: 0, none: 0 }, right: { of: 206, another: 11 } });
  says(`On the ${named.wrong.of} outages where the run had named a wrong root cause, the only ones whose rollback a team could have asked for, it pointed at the true cause in ${named.wrong.cause} of ${named.wrong.of}`);
  says(`Over all ${all.wrong.of} wrong first suspects, hand-overs included: the true cause in ${all.wrong.cause}, another service in ${all.wrong.another}, nobody in ${all.wrong.none}`);
  says(`after ${named.right.another} of the ${named.right.of} root causes named rightly (${all.right.another} of all ${all.right.of} right first suspects)`);
});
