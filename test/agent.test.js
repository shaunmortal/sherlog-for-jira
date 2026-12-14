// The agent loop on Atlassian-hosted Claude, with a scripted model in place of Forge LLMs: tool calls run and are
// fed back, a confident verified answer stands, a victim named by the cheap model hands over to the strong one,
// Atlassian's Claude failing stops the run (busy: retried first) instead of posting a verdict, a bug in the tools'
// data still ends in a hand-over, and a model that never answers is stopped by the tool budget.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readDoc } from '../src/engine/incident.js';
import { investigateAuto, modelsFrom, patient, LlmUnavailable, CHEAP, STRONG } from '../src/engine/agent.js';
import { SherlogError } from '../src/sherlog.js';

const sample = JSON.parse(readFileSync(new URL('./fixtures/engine-parity.json', import.meta.url), 'utf8')).incidents.sample.doc;
const call = (name, args) => ({ id: `t-${name}-${JSON.stringify(args)}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const reply = (...toolCalls) => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: [], tool_calls: toolCalls } }], usage: { input_tokens: 100, output_tokens: 10 } });
const submit = (service, evidence, confidence = 0.9) => reply(call('submit_ranking', {
  causes: [{ service, fault_type: 'latency', reason: 'r', confidence, evidence }], ticket_note: 'n', customer_update: 'Checkout is slow.' }));

/** A model that answers from a script per model id, recording every request it got. */
function scripted(scripts) {
  const asked = [];
  const chat = async (req) => {
    asked.push(structuredClone(req));
    const next = scripts[req.model].shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { chat, asked };
}

test('a confident answer the cited call supports stands, with the checks the server adds', async () => {
  const { chat, asked } = scripted({ [CHEAP]: [reply(call('get_metric', { service: 'cache', metric: 'latency_ms' })), submit('cache', ['c1'])] });
  const events = await investigateAuto(readDoc(structuredClone(sample)), chat);
  const verdict = events.find((e) => e.type === 'verdict');
  assert.equal(verdict.answer, 'cache');
  assert.deepEqual(verdict.route, [CHEAP]);
  assert.ok(verdict.blast.explained.includes('cart'));
  assert.ok(verdict.why_not && verdict.update_flags);
  assert.deepEqual(events.filter((e) => e.type === 'tool').map((e) => e.id), ['c0', 'c1']);
  assert.equal(events.at(-1).type, 'agent_end');
  const second = asked[1].messages;
  assert.equal(second[0].role, 'system');
  assert.deepEqual(second.at(-1), { role: 'tool', tool_call_id: asked[1].messages.at(-2).tool_calls[0].id, content: events[1].text });
});

test("the cheap model blaming a victim hands over to the strong model, whose verdict is final", async () => {
  const { chat } = scripted({
    [CHEAP]: [reply(call('get_metric', { service: 'cart', metric: 'latency_ms' })), submit('cart', ['c1'])],
    [STRONG]: [reply(call('get_metric', { service: 'cache', metric: 'latency_ms' })), submit('cache', ['c1'])],
  });
  const events = await investigateAuto(readDoc(structuredClone(sample)), chat);
  const handoff = events.find((e) => e.type === 'handoff');
  assert.match(handoff.reason, /cache would explain more of the outage than cart/);
  const verdict = events.find((e) => e.type === 'verdict');
  assert.equal(verdict.answer, 'cache');
  assert.deepEqual(verdict.route, [CHEAP, STRONG]);
  assert.equal(events.filter((e) => e.type === 'verdict').length, 1);
});

test('the pinned models while Forge LLMs lists them; once one is retired, the newest active of its class, then Sonnet', () => {
  const m = (model, cls, status = 'active') => ({ model, class: cls, status });
  const pinned = { cheap: CHEAP, strong: STRONG };
  assert.deepEqual(modelsFrom(null), pinned, 'an unread list keeps the pinned models');
  assert.deepEqual(modelsFrom({ models: [m(CHEAP, 'haiku', 'deprecated'), m(STRONG, 'opus'), m('claude-haiku-6', 'haiku')] }), pinned,
    'a deprecated model still answers');
  assert.deepEqual(modelsFrom({ models: [m('claude-haiku-4-5', 'haiku'), m('claude-haiku-6', 'haiku'), m('claude-haiku-7', 'haiku', 'deprecated'),
    m('claude-opus-5', 'opus'), m('claude-sonnet-5-5', 'sonnet')] }), { cheap: 'claude-haiku-6', strong: 'claude-opus-5' });
  assert.deepEqual(modelsFrom({ models: [m('claude-sonnet-5', 'sonnet'), m('claude-sonnet-5-5', 'sonnet')] }),
    { cheap: 'claude-sonnet-5-5', strong: 'claude-sonnet-5-5' });
  assert.deepEqual(modelsFrom({ models: [] }), pinned);
});

test('the run uses the models it is given, and its route and hand-over name them', async () => {
  const models = { cheap: 'claude-haiku-6', strong: 'claude-sonnet-5-5' };
  const { chat } = scripted({
    [models.cheap]: [reply(call('get_metric', { service: 'cart', metric: 'latency_ms' })), submit('cart', ['c1'])],
    [models.strong]: [reply(call('get_metric', { service: 'cache', metric: 'latency_ms' })), submit('cache', ['c1'])],
  });
  const events = await investigateAuto(readDoc(structuredClone(sample)), chat, () => {}, models);
  assert.deepEqual([events.find((e) => e.type === 'handoff').to, events.find((e) => e.type === 'verdict').route], [models.strong, [models.cheap, models.strong]]);
});

test("the strong model out of reach: the cheap model's answer is not named on its own, it goes to a person", async (t) => {
  t.mock.method(console, 'error', () => {});
  const lost = () => new TypeError('fetch failed');
  const { chat } = scripted({
    [CHEAP]: [reply(call('get_metric', { service: 'cart', metric: 'latency_ms' })), submit('cart', ['c1'])],
    [STRONG]: [lost(), lost(), lost()],
  });
  const events = await investigateAuto(readDoc(structuredClone(sample)), patient(chat, async () => {}, () => 0));
  const verdict = events.find((e) => e.type === 'verdict');
  assert.deepEqual([verdict.answer, verdict.escalation, verdict.unreached], [null, 'the stronger model could not be reached, so a person decides', STRONG]);
  assert.deepEqual(verdict.causes.map((c) => [c.service, c.confidence, c.verified, c.evidence]), [['cart', 0.9, true, ['c1']]]);
  assert.match(events.find((e) => e.type === 'handoff').reason, /cache would explain more of the outage than cart/);
});

test("Atlassian's Claude refusing or failing stops the run: no verdict is made up from it", async () => {
  const refused = Object.assign(new Error('no'), { status: 403 });
  const { chat } = scripted({ [CHEAP]: [refused] });
  await assert.rejects(investigateAuto(readDoc(structuredClone(sample)), chat), (err) => err instanceof SherlogError
    && !(err instanceof LlmUnavailable) && /may not use Atlassian's Claude/.test(err.message));
});

test('a busy model is retried with jitter, and one still busy after the retries is unavailable, not a verdict', async () => {
  const limited = () => Object.assign(new Error('slow down'), { status: 429 });
  const waits = [];
  const sleep = async (ms) => { waits.push(ms); };
  const { chat, asked } = scripted({ [CHEAP]: [limited(), limited(), reply(call('get_metric', { service: 'cache', metric: 'latency_ms' })), submit('cache', ['c1'])] });
  const events = await investigateAuto(readDoc(structuredClone(sample)), patient(chat, sleep, () => 0.5));
  assert.equal(events.find((e) => e.type === 'verdict').answer, 'cache');
  assert.deepEqual(waits, [1000, 2000]);
  assert.equal(asked.length, 4);
  const busy = scripted({ [CHEAP]: [limited(), limited(), limited()] });
  await assert.rejects(investigateAuto(readDoc(structuredClone(sample)), patient(busy.chat, sleep)), LlmUnavailable);
  const bad = scripted({ [CHEAP]: [Object.assign(new Error('bad request'), { status: 400 })] });
  await assert.rejects(patient(bad.chat, sleep)({ model: CHEAP }), (err) => err.status === 400); // not retried
  assert.equal(bad.asked.length, 1);
});

test("a bug in the tools' data still ends in a hand-over that says why, never a crash", async () => {
  const { chat } = scripted({ [CHEAP]: [new TypeError('boom')], [STRONG]: [new TypeError('boom')] });
  const events = await investigateAuto(readDoc(structuredClone(sample)), chat);
  const verdict = events.find((e) => e.type === 'verdict');
  assert.equal(verdict.answer, null);
  assert.match(verdict.escalation, /investigation failed: The investigation hit an unexpected error/);
});

test('a model that never answers is stopped by the tool budget, and bad arguments are an error result', async () => {
  const forever = Array.from({ length: 20 }, () => reply({ ...call('get_logs', {}), function: { name: 'get_logs', arguments: 'not json' } }));
  const { chat, asked } = scripted({ [CHEAP]: forever, [STRONG]: [...forever] });
  const events = await investigateAuto(readDoc(structuredClone(sample)), chat);
  assert.equal(asked.filter((r) => r.model === CHEAP).length, 10); // MAX_TOOL_ROUNDS + 2
  assert.match(events.find((e) => e.type === 'tool' && e.id === 'c1').text, /arguments must be an object/);
  assert.ok(asked[8].messages.some((m) => m.role === 'user' && /Tool budget used up/.test(m.content)));
  assert.equal(events.find((e) => e.type === 'verdict').escalation, 'no suspects submitted');
});
