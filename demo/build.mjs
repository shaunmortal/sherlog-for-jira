// The browser demo: the app's own pages (src/frontend) and its own server code (src/forge-only.js) in one static page,
// with nothing to install and no server. Forge's modules are swapped for the stand-ins in demo/forge.
//   node demo/build.mjs [OUT_DIR]   (demo/dist by default)
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { TOKENS_CSS } from '../test/e2e/tokens.mjs';

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const STAND_INS = { '@forge/api': 'api', '@forge/kvs': 'kvs', '@forge/events': 'events', '@forge/llm': 'llm', 'node:crypto': 'crypto' };
const COMMON = { bundle: true, minify: true, legalComments: 'eof', logLevel: 'error', jsx: 'automatic', platform: 'browser', target: 'es2022',
  define: { 'process.env.NODE_ENV': '"production"', 'process.env.SHERLOG_PARTNER_KEY': '""' } };

/** Two swaps for one importer only: the demo store reads the outage picked on the page, and the tests' fake of Forge
    storage gets Forge's condition builders alone (the stand-in for '@forge/kvs' is made with that fake). */
const FOR_ONE = { name: 'for-one', setup: (b) => {
  const swap = (filter, by, file) => b.onResolve({ filter }, ({ importer }) => (importer.endsWith(by) ? { path: at(file) } : undefined));
  swap(/samples\/demo-outages\.js$/, 'demo-store.js', './outages.js');
  swap(/^@forge\/kvs$/, 'forge-fakes.js', './forge/conditions.js');
} };

/** esbuild's options for the app's server code with the stand-ins. */
const SERVER = { ...COMMON, entryPoints: [at('./server.js')], format: 'esm', plugins: [FOR_ONE], inject: [at('./forge/buffer.js')],
  alias: Object.fromEntries(Object.entries(STAND_INS).map(([name, file]) => [name, at(`./forge/${file}.js`)])) };

/** The same server code, loaded in Node, for the tests. */
export async function loadServer() {
  const outfile = join(mkdtempSync(join(tmpdir(), 'sherlog-demo-')), 'server.mjs');
  await build({ ...SERVER, minify: false, outfile });
  return import(pathToFileURL(outfile).href);
}

/** One page of the app, drawn as the browser checks draw it (test/e2e/harness). */
const frame = (name) => ({ ...COMMON, format: 'iife', stdin: { loader: 'js', resolveDir: at('.'),
  contents: `import './frame.js';\nimport '../test/e2e/harness/bridge.js';\nimport '../src/frontend/${name}.jsx';` } });

const PAGES = ['panel', 'dashboard'];
const frameHtml = (name) => `<!doctype html>
<html lang="en" data-theme="light:light dark:dark typography:typography spacing:spacing shape:shape" data-color-mode="light">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sherlog ${name}</title>
<link rel="stylesheet" href="tokens.css"><link rel="stylesheet" href="ui-kit.css"></head>
<body><main id="root"></main><script src="${name}.js"></script></body></html>`;

export async function buildDemo(out) {
  mkdirSync(out, { recursive: true });
  await Promise.all([
    build({ ...SERVER, entryPoints: [at('./page.js')], outfile: `${out}/page.js` }),
    ...PAGES.map((name) => build({ ...frame(name), outfile: `${out}/${name}.js` })),
  ]);
  for (const name of PAGES) writeFileSync(`${out}/${name}.html`, frameHtml(name));
  writeFileSync(`${out}/tokens.css`, `/* Design tokens from @atlaskit/tokens, Apache License 2.0: https://www.apache.org/licenses/LICENSE-2.0 */\n${TOKENS_CSS}`);
  cpSync(at('../test/e2e/harness/ui-kit.css'), `${out}/ui-kit.css`);
  for (const file of ['index.html', 'page.css']) cpSync(at(`./${file}`), `${out}/${file}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = process.argv[2] ?? at('./dist');
  await buildDemo(out);
  console.log(`The demo is in ${out}: serve it with any static server.`);
}
