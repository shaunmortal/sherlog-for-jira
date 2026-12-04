// The mutation run (npm run mutation, stryker.config.json) mutates the verifier and the verdict by their line range
// in src/engine/tools.js. Lines move: this fails, with the range to write, when the range no longer starts at their
// section and ends at the file's end, and when a test file the run names is gone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const config = JSON.parse(readFileSync(new URL('../stryker.config.json', import.meta.url), 'utf8'));

test('the mutation run covers the verifier and the verdict, to the end of their file', () => {
  const lines = readFileSync(new URL('../src/engine/tools.js', import.meta.url), 'utf8').trimEnd().split('\n');
  const range = `src/engine/tools.js:${lines.findIndex((line) => line.startsWith('// --- the verifier')) + 1}-${lines.length}`;
  assert.ok(config.mutate.includes(range), `stryker.config.json should mutate ${range}, not ${config.mutate.find((m) => m.includes('tools.js'))}`);
});

test('every file the mutation run mutates or tests with exists', () => {
  const named = [...config.mutate.map((m) => m.split(':')[0]), ...config.commandRunner.command.match(/test\/[\w.-]+\.test\.js/g)];
  for (const file of named) assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), `${file} is named in stryker.config.json but is not there`);
});
