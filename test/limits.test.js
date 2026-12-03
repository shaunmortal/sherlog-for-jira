// Each site's share of investigations on Atlassian-hosted Claude: per hour and per day, starting afresh each.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countRun, RUNS_PER_DAY, RUNS_PER_HOUR } from '../src/limits.js';

test('a site gets its share each hour and each day, and a new hour or day starts afresh', () => {
  const at = (iso) => new Date(iso);
  let usage = null;
  for (let i = 0; i < RUNS_PER_HOUR; i += 1) usage = countRun(usage, at('2026-12-05T10:15:00Z')).usage;
  assert.match(countRun(usage, at('2026-12-05T10:59:00Z')).refused, /this hour/);
  assert.equal(countRun(usage, at('2026-12-05T11:00:00Z')).usage.hourRuns, 1);
  let day = { hour: '2026-12-05T09', hourRuns: 0, day: '2026-12-05', dayRuns: RUNS_PER_DAY };
  assert.match(countRun(day, at('2026-12-05T23:00:00Z')).refused, /today/);
  day = countRun(day, at('2026-12-06T00:00:00Z')).usage;
  assert.deepEqual(day, { hour: '2026-12-06T00', hourRuns: 1, day: '2026-12-06', dayRuns: 1 });
});
