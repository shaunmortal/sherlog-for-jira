// The hourly sweep (manifest.yml, scheduledTrigger sherlog-sweep): a run that stopped making progress, its consumer
// killed or its queue job lost, would otherwise stay in a working phase for good. Past the stale limit the panel already
// calls it stopped and a new run may start (src/start.js STALE_MS); the sweep also marks its record failed, with the
// reason in plain words, so the dashboard, the glance and Rovo say so too. Bounded: it reads RUN_TIMES's index over the
// window that ends at the stale limit and starts a day and an hour before it (a missed hour is caught next time), at
// most MAX_READ rows, then their runs in batches of 25. It writes only the runs that stopped, and logs what fails.
// The app has no fix check that waits on a time of its own (each runs on an event or a click), so none is retried here.
import { kvs, Sort, WhereConditions } from '@forge/kvs';
import { STALE_MS } from './start.js';
import { RUN_TIMES, runKey } from './shared.js';

export const STOPPED = 'This run stopped without finishing: it made no progress for 8 minutes. Start it again in the Sherlog panel.';
const WINDOW_MS = 25 * 60 * 60 * 1000;
const MAX_READ = 300;
const PAGE = 100; // the most rows one storage query returns
const BATCH = 25; // the most keys one batch read takes
const FINAL = ['done', 'failed'];

const stopped = (run, now) => !!run && !FINAL.includes(run.phase) && now - run.updatedAt > STALE_MS;

/** The issues whose run was last kept inside the window, newest first, at most MAX_READ. */
async function inWindow(now) {
  const to = Math.floor((now - STALE_MS) / 1000);
  const issues = [];
  let cursor;
  do {
    let query = kvs.entity(RUN_TIMES).query().index('by-time').where(WhereConditions.between(to - WINDOW_MS / 1000, to))
      .sort(Sort.DESC).limit(PAGE);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    issues.push(...page.results.map((r) => r.key));
    cursor = page.nextCursor;
  } while (cursor && issues.length < MAX_READ);
  return issues;
}

/** Mark one run failed, read again first: a run that moved on since (a new run, or progress saved) is left alone.
    ponytail: a save landing between that read and this write is overwritten; the consumer's next save writes the run
    back, as its requestId is unchanged. */
async function markStopped(issueKey, now) {
  const run = await kvs.get(runKey(issueKey));
  if (!stopped(run, now)) return false;
  await kvs.set(runKey(issueKey), { ...run, phase: 'failed', error: STOPPED, sweptAt: now });
  console.log('sherlog sweep marked a stopped run failed', issueKey, run.phase);
  return true;
}

/** The scheduled trigger's function: nothing it throws would be retried or seen, so every failure is logged here. */
export async function sweep() {
  try {
    const now = Date.now();
    const issues = await inWindow(now);
    let [read, marked] = [0, 0];
    for (let i = 0; i < issues.length; i += BATCH) {
      const got = await kvs.batchGet(issues.slice(i, i + BATCH).map((key) => ({ key: runKey(key) })));
      if (got.failedKeys.length) console.error('sherlog sweep could not read runs', got.failedKeys.map((f) => `${f.key}: ${f.error.code}`).join(', '));
      read += got.successfulKeys.length;
      for (const { key } of got.successfulKeys.filter((r) => stopped(r.value, now))) {
        const issueKey = key.slice(runKey('').length);
        try {
          if (await markStopped(issueKey, now)) marked += 1;
        } catch (err) {
          console.error('sherlog sweep could not mark', issueKey, err);
        }
      }
    }
    console.log(`sherlog sweep done: ${marked} marked failed of ${read} runs read`);
  } catch (err) {
    console.error('sherlog sweep failed', err);
  }
}
