// The browser demo (demo/build.mjs), built and used as a visitor would: the whole loop on one outage, a wrong Claude,
// and a changed record. axe-core (WCAG A and AA) checks the page and the app's frame in it at each step, in light and
// in dark, and at 320 px nothing scrolls sideways.
/* global document, window */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from 'playwright/test';
import { buildDemo } from '../../demo/build.mjs';
import { TAGS } from './harness.mjs';

const ORIGIN = 'https://demo.test'; // a secure page, as any host serves it: the demo uses the browser's own crypto
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
const NARROW = { width: 320, height: 800 };
let dir;
test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'sherlog-demo-page-'));
  await buildDemo(dir);
});

const errors = [];
test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(`${ORIGIN}/**`, (route) => {
    const file = new URL(route.request().url()).pathname.slice(1) || 'index.html';
    return route.fulfill({ body: readFileSync(join(dir, file)), contentType: TYPES[file.split('.').at(-1)] });
  });
});
test.afterEach(() => expect(errors).toEqual([]));

async function check(page, label) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target)]), `axe: ${label}`).toEqual([]);
  const wide = page.viewportSize();
  await page.setViewportSize(NARROW);
  const over = () => page.evaluate(() => [window, ...[...document.querySelectorAll('iframe')].map((f) => f.contentWindow)]
    .map((w) => w.document.documentElement.scrollWidth - w.document.documentElement.clientWidth));
  await expect.poll(async () => Math.max(...await over()), { message: `${label} at 320 px scrolls sideways` }).toBe(0);
  await page.setViewportSize(wide);
}

/** The incident filed with the first screen's one button, which opens it, with its verdict in. */
async function investigate(page, query = '') {
  await page.goto(`${ORIGIN}/${query}`);
  const start = page.getByRole('button', { name: 'File the incident' });
  await expect(start).toBeInViewport(); // with no scrolling: it is the one thing to press
  await start.click();
  const app = page.frameLocator('iframe');
  await expect(app.getByText('Record: 2 entries, intact')).toBeVisible({ timeout: 30_000 });
  return app;
}
const step = (page) => page.locator('#steps [aria-current=step] strong');

test('the whole loop: the verdict, the rollback request, the fix checked by itself, the review', async ({ page }) => {
  const app = await investigate(page, '?broke=payment');
  await expect(app.getByRole('heading', { name: /^Root cause: payment, deployed/ })).toBeVisible();
  await expect(step(page)).toHaveText('Request the rollback');
  await check(page, 'the verdict');
  // what the fix check says when the wrong service is rolled back, replayed and kept nowhere: the loop goes on as it was
  await app.getByRole('button', { name: 'Demo: replay a wrong rollback' }).click();
  await expect(app.getByText('Demo: had checkout been rolled back instead')).toBeVisible();
  await expect(app.getByText(/checkout's trouble may come from payment\. Look next at payment: it accounts for 2 of the 2 services still abnormal\./)).toBeVisible();
  await check(page, 'a wrong rollback replayed');
  await expect(step(page)).toHaveText('Request the rollback');
  await app.getByRole('button', { name: 'Request a rollback' }).click();
  await page.locator('#site').getByRole('link', { name: 'OPS-2' }).click();
  await check(page, 'the rollback request');
  await page.getByRole('button', { name: /^Complete/ }).click();
  await expect(page.locator('#site .status')).toHaveText('Completed');
  await page.locator('#site').getByRole('link', { name: 'OPS-1' }).click();
  await expect(app.getByText('The fix is verified')).toBeVisible();
  await app.getByRole('button', { name: 'Write the review' }).click();
  await page.locator('#site').getByRole('link', { name: /^Post-incident review/ }).click();
  await expect(page.getByRole('heading', { name: 'The fix, checked' })).toBeVisible();
  await expect(step(page)).toHaveCount(0); // every step is done
  await page.goto(`${page.url().split('#')[0]}#`); // the app's own dashboard, now with a run in it
  await expect(app.getByText('1 investigation finished.')).toBeVisible();
  await page.goBack();
  await check(page, 'the review');
});

test('Claude made wrong: no cause is named and no rollback offered, and a changed record is caught', async ({ page }) => {
  await page.goto(ORIGIN);
  await check(page, 'the start');
  await page.getByRole('button', { name: 'Start over with a wrong Claude' }).click();
  const app = await investigate(page, new URL(page.url()).search);
  await expect(app.getByRole('heading', { name: 'Handed to a person' })).toBeVisible();
  await expect(app.getByRole('button', { name: 'Request a rollback' })).toHaveCount(0);
  await expect(step(page)).toHaveText('A person decides');
  await page.getByRole('button', { name: 'Rewrite entry 2' }).click();
  await app.getByRole('button', { name: 'Check the record' }).click();
  await expect(app.getByText(/entry 2/i).first()).toBeVisible();
  await check(page, 'a changed record');
});

test('why not another service: the answer of the action Rovo calls', async ({ page }) => {
  await investigate(page);
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.locator('#tools [role=status]').last()).toContainText('cart');
});
