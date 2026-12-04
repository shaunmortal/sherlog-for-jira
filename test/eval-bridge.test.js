// The eval's bridge from Forge's chat to the Anthropic API: system apart, tool answers as tool_result blocks, turns of
// one role merged, never an empty turn; and an Anthropic reply read back in Forge's shape with its cost metered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meteredChat, toAnthropic } from '../eval/anthropic-chat.mjs';

test('Forge messages become Anthropic turns', () => {
  const { system, messages } = toAnthropic([
    { role: 'system', content: 'S' }, { role: 'user', content: 'alert' },
    { role: 'assistant', content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'get_metric', arguments: '{"service":"a"}' } }] },
    { role: 'tool', tool_call_id: 't1', content: 'x' }, { role: 'user', content: 'Tool budget used up' },
    { role: 'assistant', content: '' },
  ]);
  assert.equal(system, 'S');
  assert.deepEqual(messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.deepEqual(messages[1].content, [{ type: 'tool_use', id: 't1', name: 'get_metric', input: { service: 'a' } }]);
  assert.deepEqual(messages[2].content.map((b) => b.type), ['tool_result', 'text']);
  assert.deepEqual(messages[3].content, [{ type: 'text', text: '(no reply)' }]);
});

test('an Anthropic reply comes back as Forge reads it, and its cost is metered', async () => {
  const client = { messages: { create: async () => ({ stop_reason: 'tool_use', usage: { input_tokens: 1_000_000, output_tokens: 0 },
    content: [{ type: 'text', text: 'hi' }, { type: 'tool_use', id: 'u1', name: 'submit_ranking', input: { causes: [] } }] }) } };
  const meter = meteredChat(client);
  const reply = await meter.chat({ model: 'claude-haiku-5-5', messages: [{ role: 'user', content: 'x' }], tools: [], max_completion_tokens: 10 });
  assert.equal(reply.choices[0].finish_reason, 'tool_use');
  assert.equal(reply.choices[0].message.tool_calls[0].function.arguments, '{"causes":[]}');
  assert.equal(meter.spent(), 0.1);
});
