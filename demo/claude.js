// Claude in the browser demo. `recorded`: its own replies, from runs of this app in Jira on Atlassian-hosted Claude on
// these outages (record.mjs), each used only for the very request it answered (the request's SHA-256). `blaming`:
// replies written by hand to be wrong, to see what the app's checks make of them. No model is called.
import { createHash } from './forge/crypto.js';
import RECORDED from './replies.json';

const WAIT_MS = 1200; // each reply comes after this long; Claude's own took longer
export const requestHash = (request) => createHash('sha256').update(JSON.stringify(request)).digest('hex');

async function recorded(request) {
  const reply = RECORDED.replies[requestHash(request)];
  if (!reply) throw new Error('Claude was never asked this, so there is no recorded reply to give');
  return reply;
}

/** Whatever it is asked, Claude blames `service`, very sure, and cites a call that shows nothing wrong with it. */
export const blaming = (service, metric = 'error_rate') => async ({ messages }) => {
  const call = (id, name, args) => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '',
    tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] });
  if (!messages.some((m) => m.role === 'tool')) return call('look', 'get_metric', { service, metric });
  return call('submit', 'submit_ranking', { causes: [{ service, fault_type: 'latency', reason: `${service} broke first and took the shop down.`, confidence: 0.99, evidence: ['c1'] }],
    ticket_note: `${service} is the root cause.`, customer_update: 'We found the problem and are fixing it.' });
};

let model = recorded;
let wait = WAIT_MS;
/** Who answers from now on: a function of the request, or null for the recorded replies; and after how long. */
export function answerWith(next, waitMs = WAIT_MS) {
  model = next ?? recorded;
  wait = waitMs;
}
export async function answer(request) {
  await new Promise((resolve) => setTimeout(resolve, wait));
  return model(request);
}
