// The agent loop on Atlassian-hosted Claude, with a scripted model in place of Forge LLMs: tool calls run and are
// fed back, a confident verified answer stands, a victim named by the cheap model hands over to the strong one,
// a failure still ends in a verdict, and a model that never answers is stopped by the tool budget.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readDoc } from '../src/engine/incident.js';
import { investigateAuto, CHEAP, STRONG } from '../src/engine/agent.js';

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

test('a failure of the model still ends in a verdict that says why', async () => {
  const limited = Object.assign(new Error('slow down'), { status: 429 });
  const { chat } = scripted({ [CHEAP]: [limited], [STRONG]: [limited] });
  const events = await investigateAuto(readDoc(structuredClone(sample)), chat);
  const verdict = events.find((e) => e.type === 'verdict');
  assert.equal(verdict.answer, null);
  assert.match(verdict.escalation, /investigation failed: .*rate limit/);
  assert.ok(events.some((e) => e.type === 'error'));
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
