// The optional resolve gate: a workflow validator an admin adds to the resolve transition (the rule: src/gate.js),
// and the sign-off that lets a person resolve without the fix check.
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { MIN_REASON, checkResolve, cleanReason, gateMode, gateRefusedKey, needsFixCheck, signedOff, signoffKey } from './gate.js';
import { GATE_SEEN_KEY, SOURCE_KEY, forShownRun, issueKeyOf, json, readRun } from './shared.js';
import { note, said } from './record.js';

/** Who wrote a sign-off's comment, by Jira's own record: null when Jira has no such comment (deleted, or a sign-off
    kept before its comment's ID was). So Sherlog keeps no account ID to tell the signer from the person resolving. */
async function signerOf(issueKey, commentId) {
  if (!commentId) return null;
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment/${commentId}`, { headers: json });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Jira answered ${res.status} for the sign-off's comment`);
  return (await res.json())?.author?.accountId ?? null;
}

/** The gate's last decision kept in the incident's record, so the same one is not kept again. */
const gateNotedKey = (issueKey) => `gate-noted:${issueKey}`;

/** Jira's validator: app storage only, never the issue property, which anyone who can edit the issue can change.
    Jira says who is resolving (`user.accountId`). Each run is noted for the settings page's "seen working", and its
    decision on an incident Sherlog answered from monitoring in that incident's record, when it differs from the last
    one kept there; a failure to note either never changes the answer. */
export async function fixGate(args) {
  const issueKey = args?.issue?.key;
  let run = null;
  const read = async () => {
    run = await readRun(issueKey);
    return run;
  };
  const decision = await checkResolve(read, () => kvs.get(signoffKey(issueKey)), {
    readMode: () => kvs.get(SOURCE_KEY),
    readSigner: (signoff) => signerOf(issueKey, signoff.commentId),
    resolver: args?.user?.accountId,
  });
  await kvs.set(GATE_SEEN_KEY, { issueKey, at: Date.now(), result: decision.result })
    .catch((err) => console.error('sherlog resolve gate could not note that it ran', err));
  if (run?.kind === 'monitoring' && run.verdict?.answer) {
    // a gate added by hand is in no setting of Sherlog's: its refusal is how src/start.js knows it holds on this verdict
    if (!decision.result && run.requestId) {
      await kvs.set(gateRefusedKey(issueKey), run.requestId).catch((err) => console.error('sherlog resolve gate could not note its refusal', err));
    }
    const data = { requestId: run.requestId, decision: decision.result ? 'pass' : 'refuse', why: decision.result ? null : said(decision.errorMessage) };
    // only a decision that differs from the last one kept: an automation that asks again and again must not fill the record
    const now = JSON.stringify(data);
    if ((await kvs.get(gateNotedKey(issueKey)).catch(() => null)) !== now && await note(issueKey, 'resolve-gate', data)) {
      await kvs.set(gateNotedKey(issueKey), now).catch((err) => console.error('sherlog resolve gate could not note what it recorded', err));
    }
  }
  return decision;
}

/** Resolve without the fix check: the reason is posted on the incident as an internal comment in the person's name,
    so Jira itself records who. The app keeps the name shown on it and the comment's ID (never an account ID), the
    time and the reason, for this run only. */
async function signOff(issueKey, text) {
  const reason = cleanReason(text);
  if (!reason) return { error: `Say why in a sentence (at least ${MIN_REASON} characters).` };
  const run = await readRun(issueKey);
  if (!needsFixCheck(run)) return { error: 'Sherlog is not waiting on a fix check for this incident, so there is nothing to sign off.' };
  const said = `Resolved without Sherlog's fix check (Sherlog named ${run.verdict.answer}): ${reason}`;
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST', headers: json,
    body: JSON.stringify({ body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: said }] }] },
      properties: [{ key: 'sd.public.comment', value: { internal: true } }] }),
  });
  if (!res.ok) return { error: `Jira refused the comment (${res.status}), so the sign-off was not saved.` };
  const comment = await res.json();
  const signoff = { by: comment?.author?.displayName || null, at: Date.now(), reason, requestId: run.requestId, commentId: comment?.id ?? null };
  await kvs.set(signoffKey(issueKey), signoff);
  await note(issueKey, 'signoff', { requestId: run.requestId, by: signoff.by, reason, commentId: signoff.commentId });
  return { signoff };
}

/** The panel's sign-off resolvers: 'signoff' to sign off, 'signoff:get' to read the one kept for this run, and
    whether the admin requires someone else to resolve after a sign-off (`separate`). */
export function defineSignoff(resolver) {
  resolver.define('signoff', forShownRun('error', async ({ payload, context }) => {
    try {
      return await signOff(issueKeyOf(context), payload?.reason);
    } catch (err) {
      console.error('sherlog sign-off failed', err);
      return { error: 'The sign-off could not be saved. Try again in a minute.' };
    }
  }));
  resolver.define('signoff:get', async ({ context }) => {
    const issueKey = issueKeyOf(context);
    const [run, signoff, kept] = await Promise.all([readRun(issueKey), kvs.get(signoffKey(issueKey)), kvs.get(SOURCE_KEY)]);
    return { signoff: signedOff(run, signoff) ? signoff : null, separate: gateMode(kept).separate };
  });
}
