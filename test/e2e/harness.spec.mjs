// The harness itself: a UI Kit component it has no HTML for fails the check rather than being left out; the colour
// mode follows the system's, with Atlassian's token colours; and axe's contrast rule does fail on those colours.
/* global window, document, getComputedStyle */ // the page.evaluate callbacks run in the browser
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from './harness.mjs';
import { PANEL } from './scenarios.mjs';

test('a component with no HTML mapping, or a part of one outside it, fails the harness instead of being dropped', async ({ harness, page }) => {
  harness.answer(PANEL.failed);
  await harness.open('/panel');
  const drawn = (doc) => page.evaluate((d) => {
    try {
      window.__harness.draw(d);
      return 'drawn';
    } catch (e) {
      return e.message;
    }
  }, doc);
  const node = (type, children = []) => ({ type, props: {}, children });
  expect(await drawn(node('Root', [node('Stack', [node('Marquee')])]))).toBe('No HTML mapping for: Marquee');
  expect(await drawn(node('Root', [node('Tab')]))).toBe('No HTML mapping for: Tab outside TabList');
  expect(await drawn(node('Root', [node('Text', [{ type: 'String', props: { text: 'fine' }, children: [] }])]))).toBe('drawn');
});

test("the page is drawn in Atlassian's colour mode for the system's preference, and axe fails text whose contrast is too low", async ({ harness, page }, info) => {
  harness.answer(PANEL.failed);
  await harness.open('/panel');
  const dark = info.project.use.colorScheme === 'dark';
  expect(await page.evaluate(() => [document.documentElement.dataset.colorMode, getComputedStyle(document.body).backgroundColor]))
    .toEqual(dark ? ['dark', 'rgb(31, 31, 33)'] : ['light', 'rgb(255, 255, 255)']); // color.surface: #1F1F21, #FFFFFF
  await page.evaluate(() => {
    const faint = document.createElement('p');
    faint.textContent = 'Disabled-looking words';
    faint.style.color = 'var(--ds-text-disabled)';
    document.getElementById('root').append(faint);
  });
  const { violations } = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
  expect(violations.map((v) => v.id)).toEqual(['color-contrast']);
});

test('the layout audit fails what does not fit 320 px: a page that scrolls sideways, words cut off, words over words', async ({ harness, page }) => {
  harness.answer(PANEL.failed);
  await harness.open('/panel');
  await page.evaluate(() => {
    const add = (tag, text, style = '', className = '') => {
      const el = document.createElement(tag);
      el.textContent = text;
      el.style.cssText = style;
      el.className = className;
      return document.getElementById('root').appendChild(el);
    };
    add('p', 'Wider than the window', 'width: 400px');
    add('button', '', '', 'button button-default').append(add('span', 'A button name far too long to fit on one line', '', 'button-label'));
    add('p', 'Over', 'height: 0; white-space: nowrap');
    add('p', 'Under');
  });
  const failure = await harness.layout('broken on purpose').then(() => null, (e) => e.message);
  expect(failure).toContain('the page is');
  expect(failure).toContain('<p> \\"Wider than the window\\" runs past the window\'s edge');
  expect(failure).toContain('<span> \\"A button name far too long to fit on one line\\" cuts off its content');
  expect(failure).toContain('<p> \\"Over\\" lies over <p> \\"Under\\"');
});
