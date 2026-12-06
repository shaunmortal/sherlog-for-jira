// Every page and state of Sherlog's UI, drawn by the harness from the real src/frontend pages with their resolvers
// answered from fixtures: axe-core (WCAG 2.0, 2.1 and 2.2, A and AA) with no violation, in light and in dark (the two
// projects of playwright.config.mjs), and at 320 px nothing scrolls sideways, is cut off or overlaps.
import { expect, test } from './harness.mjs';
import { DASHBOARD, GADGET, GADGET_EDIT, GLANCE, PANEL, SETTINGS_PAGE } from './scenarios.mjs';

const PAGES = [['panel', PANEL], ['glance', GLANCE], ['dashboard', DASHBOARD], ['settings', SETTINGS_PAGE], ['gadget', GADGET],
  ['gadget-edit', GADGET_EDIT]];

for (const [page, states] of PAGES) {
  for (const [state, answers] of Object.entries(states)) {
    test(`${page}: ${state}`, async ({ harness }) => {
      harness.answer(answers);
      await harness.open(`/${page}`);
      await harness.axe(`${page}, ${state}`);
      await harness.layout(`${page}, ${state}`);
    });
  }
}

/** Click the control, let the page settle, and check what it shows. */
async function step(harness, locator, label) {
  await locator.click();
  await harness.settle();
  await harness.axe(label);
  await harness.layout(label);
}

test("panel: a verdict's how sure, and each of its tabs", async ({ harness, page }) => {
  test.slow(); // five states, each checked by axe and audited at two widths
  harness.answer(PANEL['verdict very likely, fix verified']);
  await harness.open('/panel');
  await step(harness, page.getByRole('button', { name: 'Show how sure, and from what' }), 'panel, how sure open');
  for (const name of [/^Ruled out/, /^Evidence/, 'Drafts', 'Why']) {
    await step(harness, page.getByRole('tab', { name }), `panel, tab ${name}`);
    await expect(page.getByRole('tab', { name })).toHaveAttribute('aria-selected', 'true');
  }
  await expect(page.getByRole('table', { name: 'The read-only calls Sherlog made, and which suspect cited each' })).toBeHidden();
});

test('panel: investigating again, and the demos', async ({ harness, page }) => {
  harness.answer({ ...PANEL['verdict very likely, fix verified'], meta: { labOn: true, noEgress: false, services: ['cart', 'payment'], faults: ['latency', 'errors'] } });
  await harness.open('/panel');
  await step(harness, page.getByRole('button', { name: 'Investigate again, earlier runs (1)' }), 'panel, investigate again');
  await expect(page.getByRole('heading', { name: 'Earlier runs on this issue' })).toBeVisible();
  await step(harness, page.getByRole('button', { name: /^Try Sherlog on a demo/ }), 'panel, the demos');
});

test('panel: resolving without the fix check', async ({ harness, page }) => {
  harness.answer(PANEL['outside the measured record']);
  await harness.open('/panel');
  await step(harness, page.getByRole('button', { name: 'Resolve without the fix check' }), 'panel, sign-off form');
  await expect(page.getByLabel('Why resolve without it?')).toBeVisible();
});

test('settings: a preset picked, the queries as JSON, a new intake secret, and the deploy guard\'s secret and fail closed', async ({ harness, page }) => {
  test.slow(); // six states, each checked by axe and audited at two widths
  harness.answer(SETTINGS_PAGE['settings, a store to connect']);
  await harness.open('/settings');
  await page.getByLabel('What sends metrics to your store').selectOption({ index: 0 });
  await harness.settle();
  await harness.axe('settings, a preset picked');
  await step(harness, page.getByLabel('Show the queries as JSON (advanced)'), 'settings, queries as JSON');
  await expect(page.getByRole('textbox', { name: 'Queries' })).toBeVisible();
  await step(harness, page.getByRole('button', { name: 'Rotate the secret' }), 'settings, intake secret shown');
  await expect(page.getByRole('heading', { name: 'Copy the secret now: Sherlog shows it once' })).toBeVisible();
  await step(harness, page.getByRole('button', { name: "Rotate the deploy guard's secret" }), 'settings, deploy guard secret shown');
  await expect(page.getByRole('heading', { name: "Copy the deploy guard's secret now: Sherlog shows it once" })).toBeVisible();
  await step(harness, page.getByLabel('Deploy guard: fail closed'), 'settings, deploy guard fails closed');
  await expect(page.getByLabel('Deploy guard: fail closed')).toBeChecked();
});

test("gadget: its edit view picks a project and saves it with the gadget", async ({ harness, page }) => {
  harness.answer(GADGET_EDIT['gadget, edit']);
  await harness.open('/gadget-edit');
  await expect(page.getByLabel('Project')).toHaveValue('1'); // Operations, the project saved, after "Every project you can see"
  await page.getByLabel('Project').selectOption({ label: 'Web (WEB)' });
  await step(harness, page.getByRole('button', { name: 'Save' }), 'gadget, edit saved');
  expect(harness.calls.filter((c) => c.key === 'view:submit').map((c) => c.payload)).toEqual([{ project: 'WEB' }]);
});
