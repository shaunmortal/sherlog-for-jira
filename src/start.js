// Starting a run, from the panel, Rovo, a demo incident or a trigger alike: the request checked, the site's limits
// counted, the run before it kept, and the job queued for the consumer (src/consumer.js).
import { kvs } from '@forge/kvs';
import { Queue } from '@forge/events';
import { SherlogError } from './sherlog.js';
import { countRun } from './limits.js';
import { slim } from './dashboard.js';
import { isDemoRun, isRealIncident } from './demo.js';
import { USAGE_KEY, historyKey, readRun, runKey, typeAndLabels } from './shared.js';

const queue = new Queue({ key: 'sherlog-runs' });
const STALE_MS = 8 * 60 * 1000; // a run with no progress for this long has stopped
const KINDS = new Set(['drill', 'moriarty', 'upload', 'sample', 'monitoring']);
// investigated inside Atlassian on Atlassian-hosted Claude, billed to the app's developer: each site has a share
export const LOCAL_KINDS = new Set(['upload', 'sample', 'monitoring']);

const busy = (run) => run && !['done', 'failed'].includes(run.phase) && Date.now() - (run.updatedAt || 0) < STALE_MS;

/** Check a request from the panel or Rovo before it is queued: only known kinds and plain values go through.
    @returns {{ kind: string, end?: number, demoStore?: boolean, service?: string, fault?: string, attachmentId?: string }} */
function cleanRequest(request) {
  const kind = request?.kind;
  if (!KINDS.has(kind)) throw new SherlogError('Unknown kind of run.');
  if (kind === 'drill' && !(typeof request.service === 'string' && typeof request.fault === 'string')) {
    throw new SherlogError('Pick a service and a fault for the drill.');
  }
  if (kind === 'upload' && !/^\d+$/.test(String(request.attachmentId || ''))) throw new SherlogError('Pick an attachment.');
  // `demoStore`: read Sherlog's demo store whatever the site has connected (a demo incident's own run)
  if (kind === 'monitoring') return { kind, end: momentOf(request.end), ...(request.demoStore === true ? { demoStore: true } : {}) };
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

const NOT_ON_INCIDENTS = 'Demos never run on a real incident, so its record stays clean. Try it on a demo incident '
  + 'instead: Create a demo incident, in Apps → Sherlog.';

export async function start(issueKey, cloudId, request, by) {
  const current = await readRun(issueKey);
  if (busy(current)) return { ...current, refused: 'Sherlog is already working on this issue.' };
  const clean = cleanRequest(request);
  // from the panel or Rovo alike: a demo would replace the incident's run and comment about the demo shop on it
  if (isDemoRun(clean) && isRealIncident(await typeAndLabels(issueKey))) return { ...(current ?? {}), refused: NOT_ON_INCIDENTS };
  if (LOCAL_KINDS.has(clean.kind)) {
    // ponytail: read-then-write, may undercount a burst. @forge/kvs 2.1.3 puts conditions on a transaction only for a
    // custom entity: a `usage` entity (declared in the manifest) set on the condition that it is unchanged, if that shows
    const counted = countRun(await kvs.get(USAGE_KEY), new Date());
    if (counted.refused) return { ...(current ?? {}), refused: counted.refused };
    await kvs.set(USAGE_KEY, counted.usage);
  }
  // two starts in the same instant can both get here and both queue: the queue runs one work item's jobs one at a
  // time (the concurrency key), and the consumer's requestId check lets only the run kept in storage go on
  await archive(issueKey, current);
  const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const queued = { phase: 'queued', kind: clean.kind, requestId, by, startedAt: Date.now(), updatedAt: Date.now(),
    ...(clean.demoStore ? { demo: true } : {}) };
  await kvs.set(runKey(issueKey), queued);
  await queue.push({ body: { issueKey, cloudId, requestId, request: clean }, concurrency: { key: issueKey, limit: 1 } });
  return queued;
}
