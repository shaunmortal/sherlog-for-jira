// An accessibility check of Sherlog's pages on a live Jira site, in a real browser: axe-core (WCAG 2.2 A and AA
// rules) over Sherlog's own content only, at desktop and narrow widths, plus the keyboard order of its controls.
// Results go to docs/a11y/<date>.json and are summarised on stdout. Nothing is clicked that changes the site.
//
//   npm i --no-save playwright @axe-core/playwright && npx playwright install chromium
//   node scripts/a11y-live.mjs --login https://your-site.atlassian.net           # sign in once; the session stays in .auth/
//   node scripts/a11y-live.mjs --issue https://your-site.atlassian.net/browse/INC-8 \
//        --dashboard 'https://your-site.atlassian.net/jira/apps/APP/ENV' --settings 'https://your-site.atlassian.net/jira/settings/apps/APP/ENV'
/* global document */ // the page.evaluate callbacks run in the browser
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  login: { type: 'string' }, issue: { type: 'string' }, dashboard: { type: 'string' }, settings: { type: 'string' } } });
const STATE = new URL('../.auth/state.json', import.meta.url).pathname;
const WIDTHS = [{ name: 'desktop', width: 1440, height: 900 }, { name: 'narrow', width: 400, height: 900 }];
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const { chromium } = await import('playwright');
const { default: AxeBuilder } = await import('@axe-core/playwright');

if (values.login) {
  mkdirSync(new URL('../.auth/', import.meta.url), { recursive: true });
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(values.login);
  console.log('Sign in in the window that opened (the script never sees your password). It saves the session as soon as');
  console.log('you are signed in; keep the window open until it says so.');
  // signed in once Atlassian has set its session cookie (only the cookie's name is looked at) and a page of the site
  // itself is open, wherever Atlassian lands after sign-in; up to 10 minutes to sign in
  const site = new URL(values.login).hostname;
  const until = Date.now() + 600_000;
  let signedIn = false;
  while (!signedIn && Date.now() < until && !page.isClosed()) {
    await page.waitForTimeout(2000);
    const names = (await context.cookies()).map((c) => c.name);
    signedIn = names.includes('cloud.session.token') && new URL(page.url()).hostname === site;
  }
  if (!signedIn) {
    if (page.isClosed()) throw new Error('The window was closed before signing in finished: run --login again.');
    await page.goto(values.login); // after sign-in on another Atlassian page, open the site to be sure
    await page.waitForTimeout(5000);
    if (!(await context.cookies()).some((c) => c.name === 'cloud.session.token')) throw new Error('Not signed in after 10 minutes: run --login again.');
  }
  await page.waitForTimeout(3000);
  await context.storageState({ path: STATE });
  await browser.close();
  console.log(`Session saved to ${STATE} (git-ignored).`);
  process.exit(0);
}
if (!existsSync(STATE)) throw new Error('No saved session: run with --login first.');

const browser = await chromium.launch();
const results = [];
for (const [kind, url] of Object.entries({ issue: values.issue, dashboard: values.dashboard, settings: values.settings })) {
  if (!url) continue;
  for (const size of WIDTHS) {
    const context = await browser.newContext({ storageState: STATE, viewport: { width: size.width, height: size.height } });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.waitForTimeout(4000); // UI Kit pages draw after their resolvers answer
    // Sherlog's own content: on an issue, the panel (the nearest ancestor of its verdict heading that holds its tabs);
    // on the app and settings pages, the page's main region
    const found = await page.evaluate((k) => {
      let c;
      if (k === 'issue') {
        const h = [...document.querySelectorAll('h2,h3')].find((e) => /^(Root cause|Handed to a person|Nothing stands out)/.test(e.textContent));
        c = h;
        while (c && !(c.querySelector && c.querySelector('[role=tablist]'))) c = c.parentElement;
      } else c = document.querySelector('main');
      if (c) c.setAttribute('data-sherlog-a11y', 'scope');
      return !!c;
    }, kind);
    if (!found) throw new Error(`No Sherlog content found on ${url}`);
    const axe = await new AxeBuilder({ page }).withTags(TAGS).include('[data-sherlog-a11y="scope"]').analyze();
    // keyboard order inside the scope: what Tab reaches, in order
    const order = await page.evaluate(() => [...document.querySelector('[data-sherlog-a11y="scope"]')
      .querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])')]
      .map((e) => (e.getAttribute('aria-label') || e.textContent || e.getAttribute('placeholder') || e.tagName).trim().replace(/\s+/g, ' ').slice(0, 60)));
    results.push({ kind, size: size.name, url, violations: axe.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help,
      nodes: v.nodes.map((n) => n.target.join(' ')).slice(0, 5) })), passes: axe.passes.length, incomplete: axe.incomplete.length, order });
    await context.close();
  }
}
await browser.close();
const day = new Date().toISOString().slice(0, 10);
mkdirSync(new URL('../docs/a11y/', import.meta.url), { recursive: true });
writeFileSync(new URL(`../docs/a11y/${day}.json`, import.meta.url), JSON.stringify({ day, tags: TAGS, results }, null, 2) + '\n');
for (const r of results) {
  console.log(`${r.kind} ${r.size}: ${r.violations.length} violations, ${r.passes} rules passed, ${r.incomplete} to review by hand`);
  for (const v of r.violations) console.log(`  - [${v.impact}] ${v.id}: ${v.help} (${v.nodes.length} nodes)`);
}
