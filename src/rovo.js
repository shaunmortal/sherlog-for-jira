// The Rovo agent's actions: answers come only from stored runs, never invented, and an action that writes runs only
// for a person who may edit the work item.
import api, { route } from '@forge/api';
import { toText, whyNot } from './report.js';
import { issueFor } from './access.js';
import { pickSpace } from './confluence.js';
import { windowEnd } from './settings.js';
import { start } from './start.js';
import { listSpaces, writeReview } from './review.js';
import { seenBefore } from './seen-before.js';
import { NOT_CONNECTED, connectedStore, editRefusal, json, readRun, sherlog } from './shared.js';

const MAX_MINUTES_AGO = 23 * 60; // Sherlog reads a store back at most a day

const actionIssue = (payload) => payload?.issueKey || payload?.context?.jira?.issueKey;
const asTheUser = (issueKey) => api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary`, { headers: json });

/** For an action that writes: the work item, if the person asking can see it and may edit it; else a refusal. */
async function issueToEdit(payload) {
  const found = await issueFor(actionIssue(payload), asTheUser);
  const refusal = found.refusal ?? (await editRefusal(found.issueKey));
  return refusal ? { refusal } : found;
}

export async function getVerdict(payload) {
  const { issueKey, refusal } = await issueFor(actionIssue(payload), asTheUser);
  console.log('sherlog action getVerdict', issueKey || 'refused');
  if (refusal) return refusal;
  const run = await readRun(issueKey);
  return toText(run, await seenBefore(issueKey, run));
}

export async function whyNotService(payload) {
  const { issueKey, refusal } = await issueFor(actionIssue(payload), asTheUser);
  console.log('sherlog action whyNotService', issueKey || 'refused');
  return refusal || whyNot(await readRun(issueKey), payload?.service);
}

export async function startDrillAction(payload, context) {
  const { issueKey, refusal } = await issueToEdit(payload);
  console.log('sherlog action startDrillAction', issueKey || 'refused');
  if (refusal) return refusal;
  const cloudId = context?.cloudId || payload?.context?.cloudId || 'rovo';
  let request = { kind: 'moriarty' };
  if (!payload?.moriarty) {
    const meta = await sherlog(cloudId).meta();
    // which service and fault a drill breaks in Sherlog's own lab: nothing guessable hangs on it
    // nosemgrep: ajinabraham.njsscan.crypto.crypto_node.node_insecure_random_generator
    const pick = (list) => list[Math.floor(Math.random() * list.length)];
    request = { kind: 'drill', service: pick(meta?.real?.services || []), fault: pick(Object.keys(meta?.faults || {})) };
  }
  try {
    const state = await start(issueKey, cloudId, request, 'rovo');
    if (state.refused) return state.refused;
  } catch (err) {
    return err.message;
  }
  const what = request.kind === 'moriarty' ? 'Moriarty is choosing what to break' : `breaking ${request.service} with ${request.fault}`;
  return `Started: ${what} on Sherlog's real system. In about two minutes the verified result is posted as an internal comment on ${issueKey}; Sherlog does not message you by itself, so ask "What did Sherlog find?" then.`;
}

export async function sampleAction(payload, context) {
  const { issueKey, refusal } = await issueToEdit(payload);
  console.log('sherlog action sampleAction', issueKey || 'refused');
  if (refusal) return refusal;
  try {
    const state = await start(issueKey, context?.cloudId || payload?.context?.cloudId || 'rovo', { kind: 'sample' }, 'rovo');
    if (state.refused) return state.refused;
  } catch (err) {
    return err.message;
  }
  return `Started: Sherlog is investigating a recorded outage of an online shop (checkout is slow, many services look red) and reports to ${issueKey}. In about a minute the verdict is posted there as an internal comment; Sherlog does not message you by itself, so ask "What did Sherlog find?" then.`;
}

export async function reviewAction(payload) {
  const { issueKey, refusal } = await issueToEdit(payload);
  console.log('sherlog action reviewAction', issueKey || 'refused');
  if (refusal) return refusal;
  const listed = await listSpaces();
  if (listed.error) return listed.error;
  const names = listed.spaces.map((sp) => (sp.key === 'personal' ? sp.name : `${sp.name} (${sp.key})`)).join(', ');
  const space = pickSpace(listed.spaces, payload?.space);
  if (!space) return `Which Confluence space should the review go in? The spaces you can use: ${names || 'none'}.`;
  const made = await writeReview(issueKey, space.id);
  return made.url ? `The post-incident review for ${issueKey} is in ${space.name}: ${made.url} (linked from the issue).` : made.error;
}

export async function monitoringAction(payload, context) {
  const { issueKey, refusal } = await issueToEdit(payload);
  console.log('sherlog action monitoringAction', issueKey || 'refused');
  if (refusal) return refusal;
  if (!(await connectedStore())) return NOT_CONNECTED;
  const ago = Number(payload?.startedMinutesAgo);
  const end = Number.isFinite(ago) ? windowEnd(Math.min(ago, MAX_MINUTES_AGO)) : undefined;
  try {
    const state = await start(issueKey, context?.cloudId || payload?.context?.cloudId || 'rovo', { kind: 'monitoring', end }, 'rovo');
    if (state.refused) return state.refused;
  } catch (err) {
    return err.message;
  }
  const window = end ? 'the 10 minutes from 5 minutes before it started' : 'the last 10 minutes';
  return `Started: Sherlog is reading ${window} from your monitoring and investigating them for ${issueKey}. In about a minute the verdict is posted there as an internal comment; Sherlog does not message you by itself, so ask "What did Sherlog find?" then.`;
}
