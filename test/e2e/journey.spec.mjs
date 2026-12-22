// The whole loop as a person clicks through it: from the dashboard, a demo incident; its investigation, then its
// verdict; a rollback requested; the fix verified; the review written. The real pages, their buttons clicked by their
// accessible names, each step's resolver answered by the journey's fake server (scenarios.mjs), and axe-core on each
// state the loop passes through.
import { expect, test } from './harness.mjs';
import { journey } from './scenarios.mjs';

test('a demo incident to its review: create, verdict, request a rollback, verify the fix, write the review', async ({ harness, page }) => {
  test.slow(); // it waits on the panel's real 3-second reads, and runs axe at each of six steps
  const { issue, answers } = journey();
  harness.answer(answers);

  await harness.open('/dashboard');
  await expect(page.getByRole('heading', { name: 'No investigations yet' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create a demo incident' })).toBeDisabled();
  await page.getByLabel('Project').selectOption({ label: 'Operations (OPS)' });
  await harness.settle();
  await page.getByRole('button', { name: 'Create a demo incident' }).click();
  await harness.settle();
  await expect(page.getByRole('heading', { name: `Created ${issue}` })).toBeVisible();
  await harness.axe('journey 1, demo incident created');

  await page.getByRole('link', { name: `Open ${issue}` }).click();
  await page.waitForURL(`**/browse/${issue}`);
  await harness.settle();
  await expect(page.getByRole('list', { name: "Sherlog's progress" })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Sherlog is working' })).toBeVisible();
  await harness.axe('journey 2, investigating');

  // the panel reads the run again every 3 seconds; the verdict then replaces the progress
  await expect(page.getByRole('heading', { level: 3, name: 'Root cause: payment' })).toBeVisible({ timeout: 10_000 });
  await harness.settle();
  await expect(page.getByRole('list', { name: "Sherlog's progress" })).toHaveCount(0);
  await harness.axe('journey 3, verdict');

  await page.getByRole('button', { name: 'Request a rollback' }).click();
  await harness.settle();
  await expect(page.getByRole('link', { name: 'OPS-44' })).toHaveAttribute('href', '/browse/OPS-44');
  await harness.axe('journey 4, rollback requested');

  await page.getByRole('button', { name: 'Verify the fix' }).click();
  await harness.settle();
  await expect(page.getByRole('heading', { name: 'The fix is verified' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Write the review' })).toBeDisabled();
  await harness.axe('journey 5, fix verified');

  await page.getByLabel('Confluence space').selectOption({ label: 'Operations (OPS)' });
  await harness.settle();
  await page.getByRole('button', { name: 'Write the review' }).click();
  await harness.settle();
  await expect(page.getByRole('link', { name: /^Open the post-incident review in Confluence/ }))
    .toHaveAttribute('href', 'https://acme.atlassian.net/wiki/spaces/OPS/pages/98411');
  await expect(page.getByRole('button', { name: 'Write the review' })).toHaveCount(0);
  await harness.axe('journey 6, review written');
  await harness.layout('journey 6, review written');

  // each action names the run it was clicked on, so the resolver can refuse one made on a screen that a newer run replaced
  const shown = expect.stringMatching(/^\d+-demo43$/);
  expect(harness.calls.filter((c) => ['demo:create', 'rollback', 'verifyFix', 'pir'].includes(c.key)).map((c) => [c.key, c.payload, c.path])).toEqual([
    ['demo:create', { project: 'OPS' }, '/dashboard'],
    ['rollback', { shown }, `/browse/${issue}`],
    ['verifyFix', { shown }, `/browse/${issue}`],
    ['pir', { spaceId: '98305', shown }, `/browse/${issue}`],
  ]);
});
