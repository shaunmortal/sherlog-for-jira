// Starting a run, from the panel, Rovo, a demo incident or a trigger alike: the request checked, the site's limits
// counted, the run before it kept, and the job queued for the consumer (src/consumer.js).
import { kvs, Filter, FilterConditions } from '@forge/kvs';
import { Queue } from '@forge/events';
import { SherlogError } from './sherlog.js';
import { RUNS_PER_HOUR, countRun } from './limits.js';
import { slim, wrongLeftBy } from './dashboard.js';
import { isDemoRun, isRealIncident } from './demo.js';
import { GUARD_KEY, USAGE_KEY, historyKey, readRun, runKey, saveRun, typeAndLabels } from './shared.js';
import { note } from './record.js';
import { gateRefusedKey, needsFixCheck, signedOff, signoffKey } from './gate.js';
import { gateOn } from './gate-setup.js';

// The site's count (src/limits.js): one row of the `usage` entity declared in manifest.yml, with a version that goes
// up by one on each write. Until the row's first write, the count is read from the plain record it was kept in before
// (USAGE_KEY), so no run counted before the move is lost.
const USAGE_ENTITY = 'usage';
const USAGE_ROW = 'site';
export const readUsage = async () => (await kvs.entity(USAGE_ENTITY).get(USAGE_ROW)) ?? kvs.get(USAGE_KEY);

// A start loses a race only to another start that was counted, and an hour holds RUNS_PER_HOUR of those: after that
// many lost races the count it reads is full and it is refused, so it never needs more tries than this. Any other
// failure of the write (storage down) is thrown after as many.
const COUNT_TRIES = RUNS_PER_HOUR + 1;

/** Count one run for the site, or say why it is refused. The row is replaced only if its version is still the one
    read (a conditional transaction), or created only if it does not exist yet; a start that loses either race reads
    what won and counts again, so starts at the same moment each count once and the limits hold exactly.
    @returns {Promise<{ refused?: string }>} */
async function countSiteRun() {
  let failure;
  for (let tries = 0; tries < COUNT_TRIES; tries += 1) {
    const usage = await readUsage();
    const counted = countRun(usage, new Date());
    if (counted.refused) return counted;
    const version = usage?.version ?? 0; // 0: no row yet
    const next = { ...counted.usage, version: version + 1 };
    /** @type {Filter<typeof next>} */
    const unchanged = new Filter();
    try {
      await (version
        ? kvs.transact().set(USAGE_ROW, next, { entityName: USAGE_ENTITY,
          conditions: unchanged.and('version', FilterConditions.equalTo(version)) }).execute()
        : kvs.entity(USAGE_ENTITY).set(USAGE_ROW, next, { keyPolicy: 'FAIL_IF_EXISTS' }));
      return counted;
    } catch (err) { // Forge documents no code for a failed condition: any failure writes nothing, so it is tried again
      failure = err;
    }
  }
  throw failure;
}

const queue = new Queue({ key: 'sherlog-runs' });
export const STALE_MS = 8 * 60 * 1000; // a run with no progress for this long has stopped (the panel's, and src/sweep.js)
const KINDS = new Set(['drill', 'moriarty', 'upload', 'sample', 'monitoring']);
// investigated inside Atlassian on Atlassian-hosted Claude, billed to the app's developer: each site has a share
export const LOCAL_KINDS = new Set(['upload', 'sample', 'monitoring']);

const busy = (run) => run && !['done', 'failed'].includes(run.phase) && Date.now() - (run.updatedAt || 0) < STALE_MS;

/** Check a request from the panel or Rovo before it is queued: only known kinds and plain values go through.
    @returns {{ kind: string, end?: number, demoStore?: boolean, service?: string, fault?: string, attachmentId?: string, anyway?: boolean }} */
function cleanRequest(request) {
  const kind = request?.kind;
  if (!KINDS.has(kind)) throw new SherlogError('Unknown kind of run.');
  if (kind === 'drill' && !(typeof request.service === 'string' && typeof request.fault === 'string')) {
    throw new SherlogError('Pick a service and a fault for the drill.');
  }
  if (kind === 'upload' && !/^\d+$/.test(String(request.attachmentId || ''))) throw new SherlogError('Pick an attachment.');
  // `demoStore`: read Sherlog's demo store whatever the site has connected (a demo incident's own run); `anyway`: have
  // Claude investigate even when nothing stands out (src/nothing-stands-out.js), as a person asked
  if (kind === 'monitoring') {
    return { kind, end: momentOf(request.end), ...(request.demoStore === true ? { demoStore: true } : {}), ...(request.anyway === true ? { anyway: true } : {}) };
  }
  return kind === 'drill' ? { kind, service: request.service, fault: request.fault }
    : kind === 'upload' ? { kind, attachmentId: String(request.attachmentId) } : { kind };
}

const DAY_SECONDS = 24 * 3600;
/** The moment to investigate, in unix seconds: the one asked for if it is within the last day, else now. */
function momentOf(end) {
  const now = Date.now() / 1000;
  return Number.isFinite(end) && end > now - DAY_SECONDS && end <= now + 60 ? end : now;
}

const MAX_HISTORY = 5;

/** Keep a finished run before a new one takes its place: its verdict, proof, the team's word and its links stay
    readable under "Earlier runs", so trying Sherlog on an issue never loses what was found there before. */
async function archive(issueKey, run) {
  if (!run || !['done', 'failed'].includes(run.phase)) return;
  const earlier = (await kvs.get(historyKey(issueKey))) || [];
  await kvs.set(historyKey(issueKey), [slim(runKey(issueKey), run), ...earlier].slice(0, MAX_HISTORY));
}

export const NOT_QUEUED = 'Sherlog could not start this investigation just now. Try again in a minute.';
const NOT_ON_INCIDENTS = 'Demos never run on a real incident, so its record stays clean. Try it on a demo incident '
  + 'instead: Create a demo incident, in Apps → Sherlog.';

/** Why a verdict that holds is not replaced. The resolve gate and the deploy guard read the newest run only
    (src/gate.js needsFixCheck), so a new run in its place, from the panel, Rovo, a file attached or the alert intake,
    would let the incident through with no fix check and no sign-off. Sherlog's demo store is nobody's system: its
    verdict is replaced freely. So is any verdict on a site where nothing acts on the hold (`acts`). */
const held = (service) => `Sherlog named ${service} as the root cause here and has not seen a fix work yet, so that `
  + `verdict stays: a new run would let this incident be resolved, and ${service} deployed, with no fix check. Verify the `
  + 'fix, or choose Resolve without the fix check, in the Sherlog panel. Then investigate again.';

/** Whether anything on this site acts on `run`'s hold: the deploy guard is set up, a resolve gate has refused to
    resolve the work item on this verdict (the only sign of one added by hand), or the gate Sherlog added covers it.
    With none of them a new run lifts nothing, and a team is free to investigate again. */
async function acts(issueKey, run) {
  if ((await kvs.get(GUARD_KEY))?.secretAt) return true;
  const refusedOn = await kvs.get(gateRefusedKey(issueKey));
  return (!!refusedOn && refusedOn === run.requestId) || (await gateOn(issueKey)).on;
}

export async function start(issueKey, cloudId, request, by) {
  const current = await readRun(issueKey);
  if (busy(current)) return { ...current, refused: 'Sherlog is already working on this issue.' };
  const clean = cleanRequest(request);
  // from the panel or Rovo alike: a demo would replace the incident's run and comment about the demo shop on it
  if (isDemoRun(clean) && isRealIncident(await typeAndLabels(issueKey))) return { ...(current ?? {}), refused: NOT_ON_INCIDENTS };
  if (needsFixCheck(current) && !current.demo && !signedOff(current, await kvs.get(signoffKey(issueKey))) && await acts(issueKey, current)) {
    return { ...current, refused: held(current.verdict.answer) };
  }
  if (LOCAL_KINDS.has(clean.kind)) {
    const { refused } = await countSiteRun();
    if (refused) return { ...(current ?? {}), refused };
  }
  // two starts in the same instant can both get here and both queue: the queue runs one work item's jobs one at a
  // time (the concurrency key), and the consumer's requestId check lets only the run kept in storage go on
  await archive(issueKey, current);
  const requestId = crypto.randomUUID();
  // an answer of Sherlog's own judged wrong here is not forgotten because the incident is investigated again (careful.js)
  const wrongBefore = current ? wrongLeftBy(slim(runKey(issueKey), current)) : null;
  const queued = { phase: 'queued', kind: clean.kind, requestId, by, startedAt: Date.now(), updatedAt: Date.now(),
    ...(clean.demoStore ? { demo: true } : {}), ...(wrongBefore ? { wrongBefore } : {}) };
  await saveRun(issueKey, queued);
  try {
    await queue.push({ body: { issueKey, cloudId, requestId, request: clean }, concurrency: { key: issueKey, limit: 1 } });
  } catch (err) { // left as queued, a run nobody will do would hold this work item for STALE_MS
    console.error('sherlog run not queued', issueKey, err);
    await saveRun(issueKey, { ...queued, phase: 'failed', error: NOT_QUEUED, updatedAt: Date.now() });
    throw new SherlogError(NOT_QUEUED);
  }
  await note(issueKey, 'investigation-started', { kind: clean.kind, by, requestId });
  return queued;
}
