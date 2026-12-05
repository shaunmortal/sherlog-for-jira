// Forge LLMs' `chat` (the OpenAI-style request src/engine/agent.js sends) over the Anthropic Messages API, with the
// same model ids and, as on Forge, no extended thinking: so this app's engine can be measured outside Forge. Every
// call's tokens are metered at the engine of record's prices (USD per million tokens, input and output).
import { appendFileSync } from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import { patient } from '../src/engine/agent.js';

export const USD_PER_MTOK = { 'claude-haiku-5-5': [0.10, 0.50], 'claude-opus-5-5': [4.00, 20.00] };

const parse = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
};

/** Forge's messages as Anthropic's: tool answers become tool_result blocks in a user turn, turns of one role merge. */
export function toAnthropic(messages) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const turns = [];
  const push = (role, blocks) => {
    const last = turns.at(-1);
    if (last?.role === role) turns[turns.length - 1] = { role, content: [...last.content, ...blocks] };
    else turns.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') push('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: String(m.content) }]);
    else if (m.role === 'assistant') {
      const blocks = [...(m.content ? [{ type: 'text', text: m.content }] : []),
        ...(m.tool_calls || []).map((c) => ({ type: 'tool_use', id: c.id, name: c.function.name, input: parse(c.function.arguments) }))];
      push('assistant', blocks.length ? blocks : [{ type: 'text', text: '(no reply)' }]);
    } else push('user', [{ type: 'text', text: String(m.content) }]);
  }
  return { system, messages: turns };
}

/** A metered chat: `spent()` is the dollars so far. */
export function meteredChat(client = new Anthropic()) {
  let usd = 0;
  const chat = async ({ model, messages, tools, max_completion_tokens }) => {
    const { system, messages: turns } = toAnthropic(messages);
    const res = await client.messages.create({
      model, max_tokens: max_completion_tokens, system, messages: turns,
      tools: tools.map((t) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters })),
    });
    const [usdIn, usdOut] = USD_PER_MTOK[model];
    usd += (res.usage.input_tokens * usdIn + res.usage.output_tokens * usdOut) / 1e6;
    const toolCalls = res.content.filter((b) => b.type === 'tool_use')
      .map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input) } }));
    const finish = res.stop_reason === 'refusal' ? 'refusal' : toolCalls.length ? 'tool_use' : 'stop';
    return {
      choices: [{ finish_reason: finish, message: { role: 'assistant', content: res.content.filter((b) => b.type === 'text').map((b) => b.text).join(''), tool_calls: toolCalls } }],
      usage: { input_tokens: res.usage.input_tokens, output_tokens: res.usage.output_tokens },
    };
  };
  return { chat, spent: () => usd };
}

const RESERVE = 0.25; // dollars kept back per task in flight: more than a hand-over to the strong model has cost
const nap = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Each task on its own meter over one shared client, `workers` side by side, so a task's cost is its own calls:
    `one(task, chat)` resolves to the task's record row, appended to `out` with its cost. No task starts once the
    dollars spent, with RESERVE kept back for each task in flight, would pass `budget`. */
export async function runBudgeted(todo, one, { budget, workers, out, client = new Anthropic(), sleep = nap, log = console.log }) {
  let spentBefore = 0; // dollars of finished tasks
  const meters = new Set(); // tasks in flight
  const spent = () => spentBefore + [...meters].reduce((a, m) => a + m.spent(), 0);
  const queue = [...todo];
  let inFlight = 0;
  let finished = 0;
  const run = async (task) => {
    const meter = meteredChat(client);
    meters.add(meter);
    const row = await one(task, patient(meter.chat, sleep));
    meters.delete(meter);
    spentBefore += meter.spent();
    const cost = Math.round(meter.spent() * 1e6) / 1e6;
    appendFileSync(out, JSON.stringify({ ...row, cost_usd: cost }) + '\n');
    finished += 1;
    log(`${finished}/${todo.length} ${JSON.stringify(task)} top=${row.top} answer=${row.answer} $${cost} (total $${spent().toFixed(2)})`);
  };
  await Promise.all(Array.from({ length: workers }, async () => {
    while (queue.length && spent() + (inFlight + 1) * RESERVE <= budget) {
      const next = queue.shift();
      inFlight += 1;
      await run(next);
      inFlight -= 1;
    }
  }));
  log(`done: ${finished} runs, $${spent().toFixed(2)}; ${queue.length} not started`);
  return { finished, spent: spent(), notStarted: queue.length };
}
