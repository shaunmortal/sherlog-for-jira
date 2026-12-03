// The port's numbers against Python's own, recorded in test/fixtures/pyformat.json: format() with half-to-even
// rounding of the exact binary value, and statistics.fmean / pstdev / math.fsum to the last bit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fixed, fmean, fsum, general, percent, pstdev } from '../src/engine/pynum.js';

const ref = JSON.parse(readFileSync(new URL('./fixtures/pyformat.json', import.meta.url), 'utf8'));

test("every number prints as Python's format() prints it", () => {
  for (const c of ref.format) {
    const got = { g4: general(c.v, 4), g2: general(c.v, 2), g: general(c.v), f1: fixed(c.v, 1, '+'),
      w61: fixed(c.v, 1, '+').padStart(6), pct: percent(c.v), f0: fixed(c.v, 0) };
    for (const [k, v] of Object.entries(got)) assert.equal(v, c[k], `${c.v} as ${k}`);
  }
});

test('baselines are computed exactly as Python computes them, to the last bit', () => {
  for (const s of ref.stats) {
    assert.equal(fsum(s.x), s.fsum);
    assert.equal(fmean(s.x), s.fmean);
    assert.equal(pstdev(s.x), s.pstdev);
  }
});
