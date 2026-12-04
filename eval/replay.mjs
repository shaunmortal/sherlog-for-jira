// Replay a recorded Sherlog run through this app's own engine: the same document, the same tool calls in the same
// order, the same submitted suspects. What the engine of record decided (the alarm, the answer or the hand-over, the
// blast radius) must come out again, here in JavaScript, with no model and no cost.
import { readDoc } from '../src/engine/incident.js';
import { investigate } from '../src/engine/agent.js';
import { blastRadius } from '../src/engine/checks.js';

const reply = (toolCalls) => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: toolCalls } }] });
const fn = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });

/** The final model's investigation: a hand-over record holds two, and its ids start again at c0. */
const lastInvestigation = (tools) => tools.slice(tools.map((t) => t.id).lastIndexOf('c0'));

/** What the engine decides now for a recorded run, beside what was recorded. */
export async function replay(record, doc) {
  const inc = readDoc(structuredClone(doc));
  const tools = lastInvestigation(record.tools);
  const script = [
    reply(tools.slice(1).map((t, i) => fn(`u${i}`, t.name, t.args))),
    reply([fn('submit', 'submit_ranking', {
      causes: record.causes.map((c) => ({ service: c.service, fault_type: c.fault_type, reason: 'recorded', confidence: c.confidence, evidence: c.evidence })),
      ticket_note: 'recorded', customer_update: 'recorded' })]),
  ];
  const events = [];
  const verdict = await investigate(inc, async () => script.shift(), record.route.at(-1), (e) => { events.push(e); return e; });
  const shows = events.filter((e) => e.type === 'tool');
  return {
    now: { alarm: inc.alarm, answer: verdict.answer ?? null, escalation: verdict.escalation ?? null,
      blast: record.answer ? blastRadius(inc, record.answer).explained : null, verified: verdict.causes.map((c) => c.verified),
      calls: shows.length },
    recorded: { alarm: record.alarm, answer: record.answer ?? null, escalation: record.escalation ?? null, blast: record.blast,
      verified: record.causes.map((c) => c.verified), calls: tools.length },
  };
}
