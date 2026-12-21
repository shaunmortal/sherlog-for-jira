// Incident memory, "Seen before": for an issue's finished run, the earlier incidents on this site whose root cause
// (the answer, else the first suspect) was the same service, those whose most abnormal reading was also the same
// first. Read from the runs the dashboard lists, and shown only for issues the person can see in Jira, as there.
import { provenRootOf, rootOf, slim, worldOf } from './dashboard.js';
import { storedRuns, visibleIssues } from './dashboard-page.js';
import { runKey } from './shared.js';

const SEEN_SHOWN = 5;

/** Whether a run's root cause read abnormal in the same metric as `metric`'s. */
const sameReading = (r, metric) => metric !== null && r.metric === metric;

/** The finished runs before `current` (both slimmed, src/dashboard.js) on other issues, from the same world, whose
    root cause is the same service: the same reading first, then the newest first. */
export function matchesOf(current, runs) {
  const service = provenRootOf(current);
  const world = worldOf(current);
  if (!service || !world) return [];
  const same = (r) => Number(sameReading(r, current.metric));
  return runs
    .filter((r) => r.issueKey !== current.issueKey && r.phase === 'done' && r.updatedAt < current.updatedAt
      && worldOf(r) === world && provenRootOf(r) === service)
    .sort((a, b) => same(b) - same(a) || b.updatedAt - a.updatedAt);
}

/** After an earlier incident's rollback did not stop the outage: the service its fix check said to look at next
    (src/run.js lookNext), else null. */
const pointedAt = (r) => (!r.fixCheck ? null : r.fixCheck.cleared ? (r.fixCheck.named ? r.fixCheck.service : null) : r.fixCheck.next?.next ?? null);

/** One earlier incident as the panel, the review and Rovo show it. */
const shown = (r, summary, metric) => ({
  issueKey: r.issueKey, summary, at: r.updatedAt, service: rootOf(r), answered: !!r.verdict.answer, metric: r.metric,
  // a fix that another service's rollback brought did not hold for this root cause: that service is where it pointed
  sameReading: sameReading(r, metric), fixHeld: r.fixCheck ? !!r.fixCheck.cleared && !r.fixCheck.named : null, review: r.pirUrl,
  ...(pointedAt(r) ? { pointedAt: pointedAt(r) } : {}),
});

/** "Seen before" for `issueKey`'s run: at most SEEN_SHOWN earlier incidents the person asking can see, and how many
    more; `sameReading` when every one shared the reading. Null when it cannot be read: it never stops the verdict. */
export async function seenBefore(issueKey, run) {
  const current = run?.phase === 'done' ? slim(runKey(issueKey), run) : null;
  const none = { service: current ? rootOf(current) : null, metric: current?.metric ?? null, sameReading: false, matches: [], more: 0 };
  if (!current || !provenRootOf(current) || !worldOf(current)) return none;
  try {
    // ponytail: the dashboard's listing, the newest 300 runs on the site; an index by root cause if a site outgrows it
    const found = matchesOf(current, await storedRuns());
    if (!found.length) return none;
    const visible = await visibleIssues(found.map((r) => r.issueKey));
    const seen = found.filter((r) => visible.has(r.issueKey)).map((r) => shown(r, visible.get(r.issueKey).summary, current.metric));
    return { ...none, sameReading: seen.length > 0 && seen.every((m) => m.sameReading), matches: seen.slice(0, SEEN_SHOWN),
      more: Math.max(0, seen.length - SEEN_SHOWN) };
  } catch (err) {
    console.error('sherlog seen before failed', issueKey, err);
    return null;
  }
}
