// The test counts README.md states, checked against what `npm test` just printed, so the README cannot claim a number
// the suite no longer has. CI pipes the test run's output into a file and runs this on it:
//   npm run test:cov | tee test-output.txt && node scripts/check-test-counts.mjs test-output.txt
import { readFileSync } from 'node:fs';

const output = readFileSync(process.argv[2], 'utf8');
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const ran = (name) => Number(output.match(new RegExp(`^ℹ ${name} (\\d+)$`, 'm'))?.[1]);
const said = (pattern) => Number(readme.match(pattern)?.[1]?.replace(/,/g, ''));
const row = (label) => said(new RegExp(`^\\| ${label}[^|]* \\| ([\\d,]+) \\|`, 'm'));

const tests = ran('tests');
const pass = ran('pass');
const todo = ran('todo');
const rows = ['Unit and integration', 'Rendered UI', 'Properties', 'Recorded cases'].map(row);
const checks = [
  ['tests in "`npm test` runs all N"', said(/`npm test` runs all ([\d,]+)/), tests],
  ['passing tests in "N pass"', said(/with no login: ([\d,]+) pass/), pass],
  ['the four rows of the tests table, added up', rows.reduce((a, n) => a + n, 0), tests],
  ['"N tests written by hand", all but the recorded cases', said(/\*\*([\d,]+) tests written by hand/), tests - rows[3]],
];
const wrong = checks.filter(([, stated, actual]) => stated !== actual);
if (!Number.isInteger(tests) || !Number.isInteger(pass) || !Number.isInteger(todo) || rows.some((n) => !Number.isInteger(n))) {
  console.error('Could not read the counts: is this the output of npm test, and does README.md still state them?');
  process.exit(1);
}
for (const [what, stated, actual] of wrong) console.error(`README.md says ${stated} for ${what}, but the run had ${actual}.`);
if (wrong.length) process.exit(1);
console.log(`README.md's test counts match the run: ${tests} tests, ${pass} pass, ${todo} todo.`);
