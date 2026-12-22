// Where the fix check points after a rollback that did not stop the outage (src/run.js lookNext), on the fix check's
// own fixtures: the figures the docs give, recomputed here (eval/look-next.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ASIDE_FIXTURE, chainFigures, chainRows } from '../eval/chain-lab.mjs';
import { demoChains, demoRows, figures, labChains, labRows, re2Rows } from '../eval/look-next.mjs';
import { fixture } from '../eval/recorded.mjs';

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
  // the chain as the app runs it, on the lab's 30 new outages: each next rollback is the one this check named
  const ran = await chainRows();
  const hard = ran.filter((r) => r.hard);
  const chain = chainFigures(ran);
  assert.deepEqual(chain, { chains: 30, open: 30, pointed: 30, reached: 30, second: 30, cleared: 22, partly: 6, held: 2, lost: 0 });
  assert.deepEqual(chainFigures(hard), { chains: 10, open: 10, pointed: 10, reached: 10, second: 10, cleared: 4, partly: 6, held: 0, lost: 0 });
  says(`The lab then ran ${chain.chains} new outages (${chain.chains - hard.length} plain, ${hard.length} hard with a decoy`);
  says(`which was the decoy in ${hard.filter((r) => r.steps[0].service === r.decoy).length} of the ${hard.length} hard ones`);
  says(`the same in ${ran.filter((r) => r.same).length} of ${chain.chains}.`);
  says(`still going in ${chain.open} of ${chain.chains} and named the culprit in ${chain.pointed} of ${chain.chains}, so the culprit was the second rollback in ${chain.second} of ${chain.chains}`);
  says(`After the culprit's rollback it said stopped in ${chain.cleared}; in ${chain.partly}, all hard, it said the symptoms had stopped, with only the decoy's CPU or memory still up; in ${chain.held} it said neither`);
  // where it said neither, a third rollback was asked for and made, of a service that was not the cause, and then it said stopped
  const neither = (rows) => rows.filter(({ culprit, steps }) => { const own = steps.find((s) => s.service === culprit); return !own.cleared && !own.partly; });
  assert.deepEqual(neither(ran).map((r) => [r.steps.length, r.steps[2].service !== r.culprit, r.steps[2].cleared]), [[3, true, true], [3, true, true]]);
  // the runs set aside (the lab's SET-ASIDE.md says why): kept, counted apart
  const aside = fixture(ASIDE_FIXTURE);
  const [busy, slept] = [await chainRows(aside.busy), await chainRows(aside.slept)];
  const apart = chainFigures([...busy, ...slept]);
  assert.deepEqual(chainFigures(busy), { chains: 11, open: 11, pointed: 11, reached: 11, second: 11, cleared: 7, partly: 2, held: 2, lost: 0 });
  assert.deepEqual(chainFigures(slept), { chains: 6, open: 6, pointed: 6, reached: 6, second: 6, cleared: 4, partly: 2, held: 0, lost: 0 });
  assert.ok([...busy, ...slept].every((r) => r.same));
  says(`${apart.chains} runs of these same outages. ${busy.length} were made while the laptop that runs the lab was also running this repository's tests, and ${slept.length} across that laptop's sleep`);
  says(`In those ${apart.chains} the check named the culprit after the wrong rollback in ${apart.pointed} of ${apart.chains}; after the culprit's rollback it said stopped in ${apart.cleared}, symptoms stopped in ${apart.partly}, neither in ${apart.held}`);
  const runs = [ran, busy, slept];
  const ended = runs.flatMap(neither).map((r) => runs.flatMap((rows) => rows.filter((o) => o.case_id === r.case_id && o !== r)));
  assert.ok(ended.flat().every((o) => !neither([o]).length));
  says(`${ended.filter((others) => others.length).length} of the ${ended.length} runs that ended in neither have another run of the same outage`);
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
