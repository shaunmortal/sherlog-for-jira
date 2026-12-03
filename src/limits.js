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
