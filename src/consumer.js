// The queue consumer: one run, start to finish (up to 900 s, outside any resolver's 25 s), then the comment. The
// panel and Rovo read its progress from the app's storage.
import { InvocationError, InvocationErrorCode } from '@forge/events';
import { chat, list } from '@forge/llm';
import { SherlogError } from './sherlog.js';
import { runDrill, runLocal, runStore } from './run.js';
import { LlmUnavailable, modelsFrom } from './engine/agent.js';
import SAMPLE from './samples/checkout-outage.js';
import { toAdf } from './report.js';
import { carefulOf } from './dashboard.js';
import { storedRuns } from './dashboard-page.js';
import { demoGet, demoTruth } from './demo-store.js';
import { LOCAL_KINDS } from './start.js';
import { note, said, verdictData } from './record.js';
import { DEMO_STORE, NOT_CONNECTED, connectedStore, getOf, indexVerdict, lokiGet, postInternal, readAttachment, readRun, saveRun, sherlog } from './shared.js';

class Superseded extends Error {}
// what a person's own steps keep on a finished run: the team's word, the rollback request, the fix check, the review
const THEIRS = ['feedback', 'rollbackKey', 'rollbackOf', 'tried', 'expected', 'expectedEntry', 'fixCheck', 'pirUrl'];
const JOB_RETRIES = 3; // tries again later while Atlassian's Claude is busy, then gives up plainly
const clock = { now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };

/** Whether Sherlog is being careful on this site (src/careful.js), from how its answers here were judged. A failure
    to read them is logged and never fails the run: it then runs at its usual bar. */
const carefulNow = () => storedRuns().then(carefulOf).catch((err) => {
  console.error('sherlog could not read how its answers were judged', err);
  return null;
});

/** An internal comment (never shown to JSM customers) with the verdict and its proof. */
async function addComment(issueKey, state) {
  return postInternal(issueKey, toAdf(state));
}

/** Atlassian's Claude stayed busy: the same request goes back on the queue (its id lets the redelivery through), in
    60-90 s, then 120-150 s, then 180-210 s, all under STALE_MS. Not counted again against the site's limits. */
async function retryLater(save, current, request, retried, issueKey) {
  // a jitter on the wait, so retries spread out; nothing guessable hangs on it
  // nosemgrep: ajinabraham.njsscan.crypto.crypto_node.node_insecure_random_generator
  const wait = 60 * (retried + 1) + Math.floor(Math.random() * 30);
  try {
    await save({ phase: 'queued', kind: request.kind, startedAt: current.startedAt, retry: { attempt: retried + 2, of: JOB_RETRIES + 1, wait } });
  } catch {
    return console.log('sherlog run superseded', issueKey);
  }
  console.log('sherlog run retries later', issueKey, wait);
  return new InvocationError({ retryAfter: wait, retryReason: InvocationErrorCode.FUNCTION_UPSTREAM_RATE_LIMITED, retryData: { attempt: retried + 1 } });
}

/** The queue consumer: one run, start to finish, then the comment. Delivery is at least once, so a repeat of a
    request that already started is ignored. */
/** Forge LLMs' chat, carrying the Claude models chosen from its list (modelsFrom); an unread list keeps the pinned ones. */
async function claude() {
  const listed = await list().catch((err) => {
    console.warn('sherlog could not list the models', err?.status ?? '', err?.message ?? err);
    return null;
  });
  return Object.assign((request) => chat(request), { models: modelsFrom(listed) });
}

export async function runJob(event) {
  const { issueKey, cloudId, requestId, request } = event.body;
  const current = await readRun(issueKey);
  if (current?.requestId !== requestId || current.phase !== 'queued') {
    console.log('sherlog run skipped (a repeat, or superseded)', issueKey, current?.phase);
    return;
  }
  console.log('sherlog run started', issueKey, request.kind);
  // a run that a newer one replaced (after it went stale) must never write over the newer one
  const save = async (state) => {
    const kept = await readRun(issueKey);
    if (kept?.requestId !== requestId) throw new Superseded();
    // the verdict shows on the panel before the run's last saves (the deploy, the comment): what a person did with it
    // in that moment stays
    const theirs = Object.fromEntries(THEIRS.filter((field) => kept[field] != null).map((field) => [field, kept[field]]));
    // a run on the demo store stays one in every state, waiting and failed too: nothing then says "your monitoring"
    await saveRun(issueKey, { ...theirs, ...(current.demo ? { demo: true } : {}), ...(current.wrongBefore ? { wrongBefore: current.wrongBefore } : {}),
      ...state, requestId, by: current.by, updatedAt: Date.now() });
  };
  let final;
  try {
    if (request.kind === 'monitoring') {
      const connected = request.demoStore ? DEMO_STORE : await connectedStore();
      if (!connected) throw new SherlogError(NOT_CONNECTED);
      const { store, lokiToken } = connected;
      // the demo store is bundled in the app: read, and its truth told, at the run's moment with no request to any host
      const get = store.demo ? demoGet(request.end) : getOf(connected);
      // started by automation from monitoring: a new incident, so its start is found from the store's alerts
      final = await runStore(store, request.end, await claude(), get, demoTruth, save, clock, current.by === 'automation', !!request.anyway, lokiGet(lokiToken),
        store.demo ? null : await carefulNow());
    } else if (LOCAL_KINDS.has(request.kind)) {
      const doc = request.kind === 'sample' ? structuredClone(SAMPLE) : await readAttachment(request.attachmentId);
      // the file investigated is named on the run: a fix check from a file read after the rollback reads it again
      final = await runLocal(doc, await claude(), save, clock, request.kind, request.kind === 'upload' ? { attachmentId: request.attachmentId } : {},
        request.kind === 'upload' ? { careful: await carefulNow() } : {});
    } else {
      final = await runDrill(sherlog(cloudId), { service: request.service, fault: request.fault, moriarty: request.kind === 'moriarty' }, save, clock);
    }
  } catch (err) {
    if (err instanceof Superseded) return console.log('sherlog run superseded', issueKey);
    const retried = event.retryContext?.retryCount ?? 0;
    if (err instanceof LlmUnavailable && retried < JOB_RETRIES) return retryLater(save, current, request, retried, issueKey);
    console.error('sherlog run failed', issueKey, request.kind, err instanceof SherlogError ? err.message : err);
    const error = err instanceof SherlogError ? err.message : 'The run failed.';
    await save({ phase: 'failed', kind: request.kind, error })
      .then(() => note(issueKey, 'investigation-failed', { requestId, kind: request.kind, error: said(error) }))
      .catch(() => console.log('sherlog run superseded', issueKey));
    return;
  }
  await note(issueKey, 'verdict', verdictData({ ...final, requestId }));
  let commented = true;
  try {
    await addComment(issueKey, final);
  } catch (err) {
    console.error('sherlog comment failed', err);
    commented = false;
  }
  await save(commented ? { ...final, commented: true } : { ...final, commentError: 'The verdict is here, but Jira refused the comment.' })
    .then(() => indexVerdict(issueKey, final))
    .catch(() => console.log('sherlog run superseded', issueKey));
}
