// The issue panel's resolvers (and the side-column glance's 'get'): the run and its history, earlier incidents with
// the same root cause, starting a run, the team's word on it, the rollback request, the fix check and the review.
// Long work never runs here (25 s): the panel queues it (src/start.js) and reads its progress from the app's storage.
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { MAX_ATTACHMENT_BYTES } from './auto.js';
import { cleanFeedback } from './feedback.js';
import { isPractice, isRealIncident } from './demo.js';
import { start } from './start.js';
import { replayWrongRollback, requestRollback, verifyFix } from './fix-check.js';
import { listSpaces, writeReview } from './review.js';
import { seenBefore } from './seen-before.js';
import { graphDeployOf } from './teamwork-graph.js';
import { SherlogError } from './sherlog.js';
import { noEgress } from './edition.js';
import { REPLACED, forEditors, forShownRun, historyKey, issueKeyOf, readRun, replaceRun, sherlog, typeAndLabels } from './shared.js';

/** The issue's JSON attachments small enough to investigate (sherlog-incident/1 documents). */
async function jsonAttachments(issueKey) {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}?fields=attachment`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`Jira answered ${res.status} for ${issueKey}.`);
  const { fields } = await res.json();
  return (fields?.attachment || [])
    .filter((a) => a.filename.toLowerCase().endsWith('.json') && a.size <= MAX_ATTACHMENT_BYTES)
    .map((a) => ({ id: String(a.id), filename: a.filename, size: a.size }));
}

export function definePanel(resolver) {
  resolver.define('get', async ({ context }) => readRun(issueKeyOf(context)));
  resolver.define('attachments', async ({ context }) => jsonAttachments(issueKeyOf(context)));
  resolver.define('meta', async ({ context }) => {
    // the Forge-only edition has no lab, and asks it nothing
    if (noEgress()) return { labOn: false, noEgress: true, services: [], faults: [] };
    const meta = await sherlog(context.cloudId).meta();
    return { labOn: !!meta?.real?.enabled, services: meta?.real?.services || [], faults: Object.keys(meta?.faults || {}) };
  });
  resolver.define('start', forEditors('refused', async ({ payload, context }) => {
    try {
      // files are read as the app, which can read any on the site: only one attached to this work item goes through
      if (payload?.kind === 'upload' && !(await jsonAttachments(issueKeyOf(context))).some((f) => f.id === String(payload.attachmentId))) {
        return { refused: 'Pick an attachment.' };
      }
      return await start(issueKeyOf(context), context.cloudId, payload, 'person');
    } catch (err) {
      return { refused: err.message };
    }
  }));
  // the panel asks here rather than trusting its own context for the work type and labels
  // `practice`: a practice incident Sherlog filed, whose run the panel can start again from the demo store
  resolver.define('realIncident', async ({ context }) => {
    const fields = await typeAndLabels(issueKeyOf(context));
    return { real: isRealIncident(fields), practice: isPractice(fields) };
  });
  resolver.define('feedback', forShownRun('refused', async ({ payload, context }) => {
    const issueKey = issueKeyOf(context);
    const run = await readRun(issueKey);
    try {
      const feedback = { ...cleanFeedback(payload, run), at: Date.now() };
      // written onto the run as it is stored at the write: a fix check kept meanwhile stays (src/shared.js replaceRun)
      return (await replaceRun(issueKey, run.requestId, (now) => ({ ...now, feedback }))) ?? { refused: REPLACED };
    } catch (err) {
      return { refused: err.message };
    }
  }));
  resolver.define('verifyFix', forShownRun('error', async ({ context }) => {
    try {
      return await verifyFix(issueKeyOf(context));
    } catch (err) {
      console.error('sherlog fix check failed', err);
      return { error: err instanceof SherlogError ? err.message : 'The fix could not be checked. Try again in a minute.' };
    }
  }));
  // a replay on the demo store that keeps nothing, so anyone who sees the incident may run it
  resolver.define('wrongRollback', async ({ context }) => {
    try {
      return await replayWrongRollback(issueKeyOf(context));
    } catch (err) {
      console.error('sherlog wrong-rollback replay failed', err);
      return { error: 'The replay could not be run. Try again in a minute.' };
    }
  });
  // `next`: the request after a rollback that did not stop the outage; `wrongFirst`: a demo incident's wrong one, on purpose
  resolver.define('rollback', forShownRun('error', async ({ payload, context }) => {
    try {
      return await requestRollback(issueKeyOf(context), context.cloudId, { next: payload?.next === true, wrongFirst: payload?.wrongFirst === true });
    } catch (err) {
      console.error('sherlog rollback request failed', err);
      return { error: 'The request could not be filed. Try again in a minute.' };
    }
  }));
  resolver.define('history', async ({ context }) => (await kvs.get(historyKey(issueKeyOf(context)))) || []);
  resolver.define('seenBefore', async ({ context }) => {
    const issueKey = issueKeyOf(context);
    return seenBefore(issueKey, await readRun(issueKey));
  });
  // the production deploy and pull request behind the root cause, as Teamwork Graph shows them to this person: asked
  // as they open the panel, never stored (src/teamwork-graph.js); null when there is none to show
  resolver.define('graphDeploy', async ({ context }) => graphDeployOf(await readRun(issueKeyOf(context)), context.cloudId));
  resolver.define('spaces', async () => listSpaces());
  resolver.define('pir', forShownRun('error', async ({ payload, context }) => writeReview(issueKeyOf(context), payload?.spaceId)));
}
