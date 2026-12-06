// The Node side of the browser checks: each page of src/frontend bundled with the harness (harness/bridge.js), served
// from memory at http://sherlog.test with Atlassian's design tokens, its resolvers answered from the test's table, and
// the checks run on it: axe-core over the WCAG 2.0, 2.1 and 2.2 A and AA rules, and a layout audit at 320 px (and at
// the desktop width the page opened at).
// `test` is Playwright's, with a `harness` fixture that fails a test on any page error or unanswered resolver.
/* global document, window, getComputedStyle, NodeFilter */ // the page.evaluate callbacks run in the browser
import { test as base, expect } from 'playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HARNESS = fileURLToPath(new URL('./harness/', import.meta.url));
const FRONTEND = fileURLToPath(new URL('../../src/frontend/', import.meta.url));
const REPORTS = fileURLToPath(new URL('../../reports/e2e/axe/', import.meta.url));
export const ORIGIN = 'http://sherlog.test';
export const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const NARROW = 320;
const QUIET_MS = 150; // nothing asked or drawn for this long: the page has settled

/** The page each path opens: an issue's panel at /browse/<key>, else the page named. */
const PAGES = { panel: 'panel', glance: 'glance', dashboard: 'dashboard', settings: 'settings', gadget: 'gadget', 'gadget-edit': 'gadget-edit',
  browse: 'panel' };
const pageOf = (path) => PAGES[path.split('/')[1]];

// The design tokens UI Kit's components are built on: @atlaskit/tokens as @forge/react's own component types depend on
// it (@atlaskit/forge-react-types), its light and dark themes, type, spacing and radii, as Atlassian's setGlobalTheme
// loads them. Each theme module's default export is its CSS.
const forgeTypes = createRequire(createRequire(require.resolve('@forge/react')).resolve('@atlaskit/forge-react-types/package.json'));
const tokens = createRequire(forgeTypes.resolve('@atlaskit/tokens/package.json'));
const THEMES = ['light', 'dark', 'typography', 'spacing', 'shape'];
const TOKENS_CSS = THEMES.map((t) => tokens(`@atlaskit/tokens/dist/cjs/artifacts/themes/atlassian-${t}.js`).default).join('\n');

const html = (page) => `<!doctype html>
<html lang="en" data-theme="light:light dark:dark typography:typography spacing:spacing shape:shape" data-color-mode="light">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sherlog: ${page}</title>
<style>${TOKENS_CSS}</style><link rel="stylesheet" href="/ui-kit.css"></head>
<body><main id="root"></main><script src="/${page}.js"></script></body></html>`;

let files = null;
/** Each page with the harness before it, bundled once per worker, as production code (as Forge bundles it). */
async function bundles() {
  files ??= Object.fromEntries(await Promise.all([...new Set(Object.values(PAGES))].map(async (page) => {
    const { outputFiles } = await build({
      stdin: { contents: `import './bridge.js';\nimport ${JSON.stringify(`${FRONTEND}${page}.jsx`)};`, resolveDir: HARNESS, loader: 'js' },
      bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', logLevel: 'error',
      define: { 'process.env.NODE_ENV': '"production"' },
    });
    return [`/${page}.js`, { body: outputFiles[0].text, contentType: 'text/javascript' }];
  })));
  return files;
}

class Harness {
  constructor(page, info) {
    this.page = page;
    this.info = info;
    this.table = {};
    this.calls = [];
    this.unanswered = new Set();
    this.pageErrors = [];
  }

  async start() {
    const served = { ...(await bundles()), '/ui-kit.css': { body: readFileSync(`${HARNESS}ui-kit.css`, 'utf8'), contentType: 'text/css' } };
    await this.page.route(`${ORIGIN}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      const page = pageOf(pathname);
      const file = served[pathname] ?? (page && { body: html(page), contentType: 'text/html' });
      return file ? route.fulfill({ status: 200, ...file }) : route.fulfill({ status: 404, body: 'not in the harness' });
    });
    await this.page.exposeFunction('__sherlogInvoke', async (key, payload, path) => {
      this.calls.push({ key, payload, path });
      if (!(key in this.table)) {
        this.unanswered.add(key);
        throw new Error(`the test gave no answer for ${key}`);
      }
      const answer = this.table[key];
      return typeof answer === 'function' ? answer(payload, { path }) : structuredClone(answer);
    });
    this.page.on('pageerror', (e) => this.pageErrors.push(e.message));
  }

  /** What each resolver answers from now on: a value, or a function of the payload (which may throw). */
  answer(table) {
    this.table = table;
  }

  /** Open a page (/panel, /browse/<key>, /glance, /dashboard, /settings, /gadget, /gadget-edit) and let it settle. */
  async open(path) {
    await this.page.goto(`${ORIGIN}${path}`);
    await this.settle();
  }

  /** Until every resolver call has its answer, React has drawn the last ForgeDoc, and nothing has moved for a moment. */
  async settle() {
    await this.page.waitForFunction((quiet) => {
      const h = window.__harness;
      return !!h && h.pending === 0 && h.reconciled > 0 && h.drawn === h.reconciled && performance.now() - h.last > quiet;
    }, QUIET_MS, { polling: 50 });
    this.expectClean();
  }

  expectClean() {
    expect(this.unanswered, 'every resolver the page called has an answer').toEqual(new Set());
    expect(this.pageErrors, 'no error in the page').toEqual([]);
  }

  /** axe-core on the whole page, with the WCAG A and AA tags; the results kept in reports/e2e/axe/. */
  async axe(label) {
    const errors = await this.page.evaluate(() => window.__harness.errors);
    expect(errors, 'the harness drew every ForgeDoc').toEqual([]);
    const results = await new AxeBuilder({ page: this.page }).withTags(TAGS).analyze();
    const scheme = this.info.project.use.colorScheme;
    const record = {
      state: label, colorScheme: scheme, url: this.page.url(), axe: results.testEngine.version, tags: TAGS,
      violations: results.violations.map(({ id, impact, help, nodes }) => ({ id, impact, help, nodes: nodes.map((n) => ({ target: n.target, summary: n.failureSummary })) })),
      // what axe could not decide, left for a person: each node with axe's reason
      incomplete: results.incomplete.map(({ id, help, nodes }) => ({ id, help,
        nodes: nodes.map((n) => ({ target: n.target, why: [...n.any, ...n.all, ...n.none].map((c) => c.message) })) })),
      passes: results.passes.map((r) => r.id),
    };
    const name = `${scheme}-${label.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
    mkdirSync(REPORTS, { recursive: true });
    writeFileSync(`${REPORTS}${name}.json`, `${JSON.stringify(record, null, 2)}\n`);
    await this.info.attach(`axe ${name}`, { body: JSON.stringify(record, null, 2), contentType: 'application/json' });
    expect(record.violations, `axe on "${label}" in ${scheme}`).toEqual([]);
    return record;
  }

  /** At 320 px wide, then at the window's own width: nothing scrolls the page sideways, runs past the window's edge, is
      cut off, or lies on top of something else. */
  async layout(label) {
    const size = this.page.viewportSize();
    for (const width of [NARROW, size.width]) {
      await this.page.setViewportSize({ width, height: size.height });
      await this.settle();
      expect(await this.page.evaluate(audit), `the layout of "${label}" at ${width} px`).toEqual([]);
    }
  }
}

/** The layout audit, run in the page: a box check of every element and every line of text under #root. What a box of
    its own scrolls sideways (a data table, a code block, as WCAG 1.4.10 allows) may run past the window's edge, but is
    still checked for being cut off or overlapping. */
function audit() {
  const root = document.getElementById('root');
  const width = document.documentElement.clientWidth;
  const name = (el) => `<${el.tagName.toLowerCase()}> "${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 50)}"`;
  const scrolls = (el) => ['auto', 'scroll'].includes(getComputedStyle(el).overflowX);
  const scrollers = [...root.querySelectorAll('*')].filter(scrolls);
  const inScroller = (el) => scrollers.some((s) => s !== el && s.contains(el));
  const shown = (r) => r.width > 1 || r.height > 1; // a visually hidden label is 1 x 1 on purpose
  const problems = [];
  if (document.documentElement.scrollWidth > width) {
    problems.push(`the page is ${document.documentElement.scrollWidth} px wide in a ${width} px window, so it scrolls sideways`);
  }
  for (const el of root.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (!el.getClientRects().length || !shown(r)) continue;
    if (!inScroller(el) && (r.left < -0.5 || r.right > width + 0.5)) problems.push(`${name(el)} runs past the window's edge (${Math.round(r.left)} to ${Math.round(r.right)} px)`);
    const style = getComputedStyle(el);
    const clips = style.overflowX !== 'visible' || style.overflowY !== 'visible';
    // a field scrolls the text typed in it, by design
    if (clips && !scrolls(el) && !el.matches('input, textarea, select') && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) {
      problems.push(`${name(el)} cuts off its content (${el.scrollWidth} x ${el.scrollHeight} px in ${el.clientWidth} x ${el.clientHeight})`);
    }
  }
  // every line of text and every control, against each other one neither inside it nor holding it
  const boxes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let t = walker.nextNode(); t; t = walker.nextNode()) {
    const owner = t.parentElement;
    if (!t.textContent.trim() || !shown(owner.getBoundingClientRect())) continue;
    const range = document.createRange();
    range.selectNodeContents(t);
    for (const r of range.getClientRects()) if (r.width > 0.5 && r.height > 0.5) boxes.push({ owner, r });
  }
  for (const el of root.querySelectorAll('button, input, select, textarea, [role=img], figure')) {
    const r = el.getBoundingClientRect();
    if (shown(r)) boxes.push({ owner: el, r });
  }
  // top to bottom, so each box is held only against those that start above its bottom
  boxes.sort((a, b) => a.r.top - b.r.top);
  const seen = new Set();
  for (const [i, a] of boxes.entries()) {
    for (let j = i + 1; j < boxes.length && boxes[j].r.top < a.r.bottom - 1; j += 1) {
      const b = boxes[j];
      if (a.owner.contains(b.owner) || b.owner.contains(a.owner)) continue;
      const x = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const y = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      const pair = `${name(a.owner)} lies over ${name(b.owner)}`;
      if (x > 1 && y > 1 && !seen.has(pair)) {
        seen.add(pair);
        problems.push(pair);
      }
    }
  }
  return problems;
}

export const test = base.extend({
  harness: async ({ page }, use, info) => {
    const harness = new Harness(page, info);
    await harness.start();
    await use(harness);
    harness.expectClean();
  },
});
export { expect };
