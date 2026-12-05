// The type check of src/ (tsconfig.json: JavaScript checked by tsc, from its JSDoc and what it infers). Fails on every
// type error but those HELD below: files another branch is rewriting, each excused only for the error codes it has
// today, so a new kind of error in them still fails. Remove an entry when its branch lands.
//
//   npm run typecheck
import { spawnSync } from 'node:child_process';

const HELD = {
  // owned by the demo store's branch: `state` takes the type of its first literal, so the verdict added later is flagged
  'src/run.js': ['TS2339', 'TS2353'],
  // being rewritten on the settings branch: it reads its resolvers' answers untyped, and names an egress type by string
  'src/frontend/settings.jsx': ['TS2339', 'TS2820'],
};

const tsc = spawnSync('npx', ['--no-install', 'tsc', '--noEmit', '--pretty', 'false', '-p', '.'], { encoding: 'utf8' });
if (tsc.error) throw tsc.error;
// an error is its first line and the indented lines under it
const errors = `${tsc.stdout}${tsc.stderr}`.split(/\n(?=\S)/).filter((e) => /error TS\d+/.test(e));
const isHeld = (e) => {
  const [, file, code] = /^(\S+?)\(\d+,\d+\): error (TS\d+)/.exec(e) || [];
  return HELD[file]?.includes(code);
};
const failing = errors.filter((e) => !isHeld(e));
if (failing.length || (tsc.status !== 0 && !errors.length)) {
  console.error(failing.join('\n') || `tsc exited with ${tsc.status}:\n${tsc.stdout}${tsc.stderr}`);
  process.exit(1);
}
console.log(`no type errors in src/ (${errors.length} held in files other branches are rewriting: ${Object.keys(HELD).join(', ')})`);
