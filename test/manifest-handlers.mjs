// Every `handler: index.NAME` in manifest.yml must be exported by src/index.js, and every resource path must exist:
// a renamed function would otherwise deploy and fail only when Jira calls it.
import { readFileSync, existsSync } from 'node:fs';

const manifest = readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8');
const source = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
const handlers = [...manifest.matchAll(/handler:\s*index\.(\w+)/g)].map((m) => m[1]);
// declared here (`export const handler`), or passed on from the module that holds it (`export { runJob } from`)
const exported = new Set([...[...source.matchAll(/export (?:async )?(?:function|const) (\w+)/g)].map((m) => m[1]),
  ...[...source.matchAll(/export \{([^}]*)\} from/g)].flatMap((m) => m[1].split(',').map((n) => n.trim().split(/\s+as\s+/).pop()))]);
const missing = handlers.filter((h) => !exported.has(h));
const paths = [...manifest.matchAll(/path:\s*(\S+\.jsx)/g)].map((m) => m[1]);
const absent = paths.filter((p) => !existsSync(new URL(`../${p}`, import.meta.url)));
if (missing.length || absent.length) {
  console.error(`manifest names handlers not exported: ${missing.join(', ') || 'none'}; missing resources: ${absent.join(', ') || 'none'}`);
  process.exit(1);
}
console.log(`${handlers.length} handlers exported, ${paths.length} resources present`);
