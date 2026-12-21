// What fixed will look like, written before the rollback and scored after it: the figures docs/ACCURACY.md gives are
// the ones eval/expected.mjs computes from the fix check's own fixtures, and the documents say them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { demoRows, figures, labRows, re2Rows } from '../eval/expected.mjs';

const ACCURACY = readFileSync(new URL('../docs/ACCURACY.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
const says = (words) => assert.ok(ACCURACY.includes(words), `docs/ACCURACY.md should say: ${words}`);
const short = ({ of, all, none, back, readings, cleared }) => ({ of, all, none, back, readings, cleared });

test('real rollbacks in the lab: every reading written down came back after 19 of 29 fixes, and after none of the 10 wrong rollbacks', async () => {
  const { fixed, not } = figures(await labRows());
  assert.deepEqual(short(fixed), { of: 29, all: 19, none: 0, back: 84, readings: 101, cleared: 18 });
  assert.deepEqual(short(not), { of: 10, all: 0, none: 6, back: 11, readings: 51, cleared: 0 });
  says('after the 29 real rollbacks of the culprit, every reading written down came back in 19 (84 of 101 readings)');
  says('after the 10 of a wrong service, in none (11 of 51 readings, and no reading at all in 6)');
});

test('the 10 real fixes after which a written reading stayed up: only the planted decoy\'s CPU or memory in 9, CPU across five services in 1', async () => {
  const open = (await labRows()).filter((r) => r.fixed && r.back < r.of);
  assert.equal(open.length, 10);
  const decoyOnly = open.filter((r) => r.decoy && r.up.every((u) => [`${r.decoy} cpu`, `${r.decoy} memory`].includes(u)));
  assert.equal(decoyOnly.length, 9);
  const [other] = open.filter((r) => !decoyOnly.includes(r));
  assert.deepEqual([other.decoy, other.up.length, other.up.every((u) => u.endsWith(' cpu')), other.up.includes(`${other.culprit} cpu`)], [null, 5, true, true]);
  says("in 9 only the CPU or memory of the decoy the lab had planted on another service, which no rollback of the culprit removes; in 1 the CPU of five services, the culprit's among them");
  // and the one real fix where every written reading came back and the check still held: a reading not on the list
  const held = (await labRows()).filter((r) => r.fixed && r.back === r.of && !r.cleared);
  assert.deepEqual(held.map((r) => [r.up.length, r.unlisted]), [[0, 1]]);
});

test("the demo store's replay: all came back after each of the 4 fixes, none after the 40 wrong rollbacks", async () => {
  const { fixed, not } = figures(await demoRows());
  assert.deepEqual(short(fixed), { of: 4, all: 4, none: 0, back: 11, readings: 11, cleared: 4 });
  assert.deepEqual(short(not), { of: 40, all: 0, none: 40, back: 0, readings: 110, cleared: 0 });
  says("In the demo store's replay: 4 of 4, and 0 of 40");
});

test('RE2 with nothing fixed: never all back while the fault was on; all back in 3 outages whose fault had faded, and nothing cleared', async () => {
  const rows = await re2Rows();
  const on = figures(rows.filter((r) => r.on)).not;
  const off = figures(rows.filter((r) => !r.on)).not;
  assert.deepEqual([on.of, on.all, on.cleared], [241, 0, 0]);
  assert.deepEqual([off.of, off.all, off.cleared], [11, 3, 0]);
  // what held those 3: readings the check still found abnormal that were not on the list
  assert.ok(rows.filter((r) => !r.on && r.back === r.of).every((r) => r.unlisted > 0));
  // the limit written is the check's own, kept exactly: a written reading the check still finds abnormal has not come back
  assert.ok(rows.every((r) => !r.cleared || r.back === r.of));
  assert.equal(on.full + off.full, 61);
  says('in 0 of the 241 outages whose fault was still on');
  says('in 3 of the other 11');
  says('61 of the 252 lists held 8 readings');
});
