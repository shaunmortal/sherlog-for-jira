// The optional resolve gate: a workflow validator an admin adds to the resolve transition (the rule: src/gate.js),
// and the sign-off that lets a person resolve without the fix check.
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { MIN_REASON, checkResolve, cleanReason, needsFixCheck, signedOff, signoffKey } from './gate.js';
import { forEditors, issueKeyOf, json, readRun } from './shared.js';

/** Jira's validator: app storage only, never the issue property, which anyone who can edit the issue can change. */
export async function fixGate(args) {
  const issueKey = args?.issue?.key;
  return checkResolve(() => readRun(issueKey), () => kvs.get(signoffKey(issueKey)));
}

/** Resolve without the fix check: the reason is posted on the incident as an internal comment in the person's name,
    so Jira itself records who. The app keeps the name shown on it (never an account ID), the time and the reason,
    for this run only. */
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
  const signoff = { by: (await res.json())?.author?.displayName || null, at: Date.now(), reason, requestId: run.requestId };
  await kvs.set(signoffKey(issueKey), signoff);
  return { signoff };
}

/** The panel's sign-off resolvers: 'signoff' to sign off, 'signoff:get' to read the one kept for this run. */
export function defineSignoff(resolver) {
  resolver.define('signoff', forEditors('error', async ({ payload, context }) => {
    try {
      return await signOff(issueKeyOf(context), payload?.reason);
    } catch (err) {
      console.error('sherlog sign-off failed', err);
      return { error: 'The sign-off could not be saved. Try again in a minute.' };
    }
  }));
  resolver.define('signoff:get', async ({ context }) => {
    const issueKey = issueKeyOf(context);
    const [run, signoff] = await Promise.all([readRun(issueKey), kvs.get(signoffKey(issueKey))]);
    return { signoff: signedOff(run, signoff) ? signoff : null };
  });
}
