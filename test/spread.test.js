// How the outage spread, drawn under the verdict: what the panel says of each service (verdict-words.js) and the boxes
// a person sees (src/frontend/spread.jsx), before and after the fix is verified. The spread itself, which service leads
// to the cause, is tested with the engine's other edges in mutation-edges.test.js.
import { test, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeVerdict } from '../src/run.js';
import { spreadOf } from '../src/frontend/verdict-words.js';
import { DONE, HANDED, PANEL_OPENS, answer, component, h, mount, openPage } from './ui-render.js';

test('a run keeps the spread with its verdict, and a verdict without one is kept as before', () => {
  const way = [{ service: 'cart', via: 'cache', hops: 1 }];

  assert.deepEqual(summarizeVerdict({ answer: 'cache', causes: [], spread: way }).spread, way);
  assert.equal('spread' in summarizeVerdict({ answer: 'cache', causes: [] }), false);
});

// --- the words ----------------------------------------------------------------------------------------------------

const WAY = [
  { service: 'cart', via: 'cache', hops: 1 }, { service: 'checkout', via: 'cart', hops: 2 }, { service: 'frontend', via: 'checkout', hops: 3 },
];
const SPREAD = { ...DONE, verdict: { ...DONE.verdict, spread: WAY } };
const fixed = (fixCheck) => ({ ...SPREAD, fixCheck });

test('the title counts the services that look broken and says how many trace back to the cause', () => {
  const { title, cause, tiers, fixed: held, others } = spreadOf(SPREAD);

  assert.equal(title, '4 services look broken, and all of them trace back to cache.');
  assert.deepEqual(cause, { service: 'cache', says: 'Root cause' });
  assert.deepEqual(tiers, [
    [{ service: 'cart', says: 'Calls cache' }], [{ service: 'checkout', says: 'Calls cart' }], [{ service: 'frontend', says: 'Calls checkout' }],
  ]);
  assert.equal(held, false);
  assert.equal(others, null);
});

test('two services are said as two', () => {
  const run = { verdict: { answer: 'cache', blast: { abnormal: ['cache', 'cart'], explained: ['cache', 'cart'] }, spread: WAY.slice(0, 1) } };

  assert.equal(spreadOf(run).title, '2 services look broken, and both trace back to cache.');
});

test('a service the cause does not explain is named apart, never drawn as its victim', () => {
  const run = { verdict: { answer: 'cache', blast: { abnormal: ['cache', 'cart', 'mail'], explained: ['cache', 'cart'] }, spread: WAY.slice(0, 1) } };
  const said = spreadOf(run);

  assert.equal(said.title, '3 services look broken, and 2 of them trace back to cache.');
  assert.equal(said.others, 'Also abnormal, and not explained by cache: mail.');
  assert.deepEqual(said.tiers.flat().map((s) => s.service), ['cart']);
});

test('once the fix is verified, every service is said to be back to normal', () => {
  const said = spreadOf(fixed({ cleared: true, service: 'cache', stillAbnormal: [] }));

  assert.equal(said.fixed, true);
  assert.equal(said.title, 'With cache rolled back, all 4 services are back to normal.');
  assert.equal(said.cause.says, 'Rolled back');
  assert.deepEqual([...new Set(said.tiers.flat().map((s) => s.says))], ['Back to normal']);
  // the rollback that stopped it was another service's (the incident's chain of rollbacks): that one is the one rolled back
  const other = said.tiers.flat()[0].service;
  const chained = spreadOf(fixed({ cleared: true, service: other, named: 'cache', tried: ['cache'], stillAbnormal: [] }));
  assert.equal(chained.title, `With ${other} rolled back, all 4 services are back to normal.`);
  assert.equal(chained.cause.says, 'Back to normal');
  assert.deepEqual(chained.tiers.flat().filter((s) => s.says === 'Rolled back').map((s) => s.service), [other]);
});

test('a fix that did not clear it, or only stopped the symptoms, turns nothing green', () => {
  for (const check of [{ cleared: false, stillAbnormal: [] }, { cleared: false, partly: true, stillAbnormal: [] }]) {
    assert.deepEqual(spreadOf(fixed(check)), spreadOf(SPREAD));
  }
});

test('a hand-over, an outage of one service and a run from before the spread was kept draw nothing', () => {
  assert.equal(spreadOf(HANDED), null);
  assert.equal(spreadOf(DONE), null);
  assert.equal(spreadOf({ verdict: { ...DONE.verdict, spread: [] } }), null);
  assert.equal(spreadOf({}), null);
});

test('a tier with many services shows the first four and says how many more', () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f'];
  const run = { verdict: { answer: 'db', blast: { abnormal: ['db', ...names], explained: ['db', ...names] },
    spread: names.map((service) => ({ service, via: 'db', hops: 1 })) } };

  const [tier] = spreadOf(run).tiers;

  assert.deepEqual(tier.map((s) => s.service), ['a', 'b', 'c', 'd', 'and 2 more']);
  assert.equal(tier.at(-1).says, 'Call db');
});

// --- what a person sees -------------------------------------------------------------------------------------------

beforeEach(() => mock.timers.enable({ apis: ['setInterval'] }));
afterEach(() => mock.timers.reset());

const colours = (screen) => screen.all('Box').map((b) => b.props.xcss?.backgroundColor).filter(Boolean);

test('the panel draws the cause first, then each service in the order the outage reached it', async () => {
  answer({ ...PANEL_OPENS, get: SPREAD, spaces: { spaces: [] }, 'signoff:get': { signoff: null } });
  const words = (await openPage('panel')).text().split('\n');
  const from = words.indexOf('4 services look broken, and all of them trace back to cache.');

  assert.ok(from > 0);
  assert.deepEqual(words.slice(from + 1, from + 12), ['cache', 'Root cause', '→', 'cart', 'Calls cache', '→', 'checkout', 'Calls cart', '→', 'frontend', 'Calls checkout']);
});

test('red for what broke, amber for what it slowed, green once the fix is verified', async () => {
  const { SpreadMap } = component('spread');
  const before = await mount(h(SpreadMap, { run: SPREAD }));
  const after = await mount(h(SpreadMap, { run: fixed({ cleared: true, service: 'cache', stillAbnormal: [] }) }));

  assert.deepEqual(colours(before), ['color.background.danger', ...Array(3).fill('color.background.warning')]);
  assert.deepEqual(colours(after), Array(4).fill('color.background.success'));
});
