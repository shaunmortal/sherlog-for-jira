// What one Jira site may spend: investigations on Atlassian-hosted Claude are billed to the app's developer, so each
// site gets a share per hour and per day. Counted in the site's own Forge storage, one small record overwritten.

export const RUNS_PER_HOUR = 20;
export const RUNS_PER_DAY = 100;

/** The usage record after one more run at `now` (a Date), or why the run is refused. Pure, so it is easy to test. */
export function countRun(usage, now) {
  const hour = now.toISOString().slice(0, 13);
  const day = hour.slice(0, 10);
  const thisHour = usage?.hour === hour ? usage.hourRuns : 0;
  const today = usage?.day === day ? usage.dayRuns : 0;
  if (thisHour >= RUNS_PER_HOUR) return { refused: `This site has used its ${RUNS_PER_HOUR} Sherlog investigations for this hour. Try again after ${hour.slice(11)}:59 UTC.` };
  if (today >= RUNS_PER_DAY) return { refused: `This site has used its ${RUNS_PER_DAY} Sherlog investigations for today (UTC). Try again tomorrow.` };
  return { usage: { hour, hourRuns: thisHour + 1, day, dayRuns: today + 1 } };
}

// The alert intake's web trigger (src/intake.js): each site's share of requests an hour, so a caller with the secret
// cannot flood Jira with work items or attachments. Alertmanager sends each alert group again every few minutes while
// it fires, and the investigations they start are counted above as well.
export const INTAKE_PER_HOUR = 240;

/** The intake's count after one more request at `now` (a Date), or null when this hour's share is used. Pure. */
export function countIntake(usage, now) {
  const hour = now.toISOString().slice(0, 13);
  const count = usage?.hour === hour ? usage.count : 0;
  return count < INTAKE_PER_HOUR ? { hour, count: count + 1 } : null;
}
