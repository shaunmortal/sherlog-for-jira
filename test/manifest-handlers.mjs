// Every `handler: FILE.NAME` in manifest.yml (or the manifest named, such as editions/forge-only/manifest.yml) must be
// exported by src/FILE.js beside it, and every resource path must exist beside it: a renamed function would otherwise
// deploy and fail only when Jira calls it.
import { readFileSync, existsSync } from 'node:fs';

const at = new URL(process.argv[2] ?? 'manifest.yml', new URL('../', import.meta.url));
const manifest = readFileSync(at, 'utf8');
const handlers = [...manifest.matchAll(/handler:\s*([\w-]+)\.(\w+)/g)].map(([, file, name]) => ({ file, name }));
/** What src/FILE.js exports: declared there (`export const handler`), or passed on (`export { runJob } from`). */
function exportsOf(file) {
  const source = readFileSync(new URL(`src/${file}.js`, at), 'utf8');
  return new Set([...[...source.matchAll(/export (?:async )?(?:function|const) (\w+)/g)].map((m) => m[1]),
    ...[...source.matchAll(/export \{([^}]*)\} from/g)].flatMap((m) => m[1].split(',').map((n) => n.trim().split(/\s+as\s+/).pop()))]);
}
const missing = handlers.filter(({ file, name }) => !exportsOf(file).has(name)).map(({ file, name }) => `${file}.${name}`);
const paths = [...manifest.matchAll(/path:\s*(\S+\.jsx)/g)].map((m) => m[1]);
const absent = paths.filter((p) => !existsSync(new URL(p, at)));
if (missing.length || absent.length) {
  console.error(`manifest names handlers not exported: ${missing.join(', ') || 'none'}; missing resources: ${absent.join(', ') || 'none'}`);
  process.exit(1);
}
console.log(`${handlers.length} handlers exported, ${paths.length} resources present`);
