// Every Sherlog run on the site, as the dashboard shows it: how Sherlog has done here, in figures that say what they
// are out of, and one row per issue. Plain values only, so this is tested without Forge.

import { needsFixCheck } from './gate.js';
import { OWN_KINDS, RIGHT_TO_RELAX, carefulNote } from './careful.js';
import { sureFor, unproven } from './frontend/verdict-words.js';

const LAB = new Set(['drill', 'moriarty']);

/** The run's root cause: the answer, else the first suspect. */
export const rootOf = (run) => run.verdict?.answer ?? run.verdict?.causes?.[0]?.service ?? null;

/** The same, to count as a root cause or to match with other incidents: null for a first suspect whose evidence failed
    the code check. (It is still judged, right or wrong, with the rest: judgementOf.) */
export const provenRootOf = (run) => (unproven(run) ? null : rootOf(run));

/** Which incidents a run is compared with: the team's own (from a file or their monitoring), or the demo store's
    simulated shop. A sample or a lab drill is no incident of the team's, so it has no memory. */
export const worldOf = (run) => {
  if (run.kind === 'monitoring' && run.demo) return 'demo';
  return ['monitoring', 'upload'].includes(run.kind) ? 'team' : null;
};

/** The root cause's most abnormal reading, a metric's name: the charted one, else the first look's for that service. */
function rootMetric(run, service) {
  if (run.reading?.service === service) return run.reading.metric;
  return run.firstLook?.suspects?.find((s) => s.service === service)?.metric ?? null;
}

/** What the page needs from a stored run, and nothing else: no drafts, no reasons, no telemetry. `metric` is the
    root cause's (the answer, else the first suspect) most abnormal reading, for "Seen before" (src/seen-before.js). */
export function slim(key, run) {
  const v = run.verdict || {};
  const top = v.causes?.[0];
  const root = rootOf(run);
  return {
    issueKey: key.replace(/^run:/, ''), kind: run.kind, phase: run.phase, service: run.service ?? null,
    metric: root ? rootMetric(run, root) : null,
    fault: run.fault ?? null, demo: !!run.demo, updatedAt: run.updatedAt ?? 0, pirUrl: run.pirUrl ?? null, feedback: run.feedback ?? null,
    ...(run.quietLastMinute ? { quietLastMinute: true } : {}), // outside what "how sure" was measured on: its row says so
    verdict: run.verdict ? { answer: v.answer ?? null, escalation: v.escalation ?? null, ...(v.nothing ? { nothing: true } : {}),
      causes: top ? [{ service: top.service, confidence: top.confidence ?? null, ...(unproven(run) ? { verified: false } : {}) }] : [] } : null,
    rollback: run.rollback ? { service: run.rollback.service, proves: !!run.rollback.proves } : null,
    duel: run.duel?.score ? { score: run.duel.score } : null,
    truth: run.truth ? { root: run.truth.root, aiRight: !!run.truth.aiRight } : null,
    fixCheck: run.fixCheck ?? null,
    ...(run.tried?.length ? { tried: run.tried.map(({ service }) => ({ service })) } : {}), // earlier rollbacks that did not stop it
    rollbackRequested: !!run.rollbackKey, // that the team asked for it, not the request's key
    ...(run.wrongBefore ? { wrongBefore: run.wrongBefore } : {}), // an answer judged wrong that this run replaced (start.js)
  };
}

/** How the run's root cause (the answer, else the first suspect) was judged, if it was: by the team's word, which is
    theirs to give, else a fix check after their rollback, else a lab rollback. Symptoms that stopped judge nothing,
    and a run where nothing stood out named no cause to judge. */
export function judgementOf(run) {
  if (run.phase !== 'done' || !rootOf(run)) return null;
  if (run.feedback) return { by: 'team', right: !!run.feedback.right };
  const fixed = byFix(run);
  if (fixed !== null) return { by: 'fix', right: fixed };
  if (run.rollback) return { by: 'rollback', right: !!run.rollback.proves };
  return null;
}

/** What the fix checks say of the root cause named: wrong once its own rollback left the outage going (now, or
    earlier in the incident's chain of rollbacks: `tried`), or once another service's rollback stopped it (`named`,
    src/fix-check.js keepFix); right when its own rollback stopped it; null while neither is known. */
function byFix(run) {
  const fix = run.fixCheck;
  const root = rootOf(run);
  if ((run.tried ?? []).some((t) => t.service === root) || (fix && !fix.cleared && !fix.partly && !fix.named)) return false;
  return fix?.cleared ? !fix.named : null;
}

/** An answer Sherlog named by itself from the team's telemetry; one handed to a person is nobody's answer to judge. */
const isOwn = (run) => !run.demo && OWN_KINDS.includes(run.kind) && !!run.verdict?.answer;

/** The time of a wrong answer of Sherlog's own that `run` (slimmed) leaves behind when a newer run takes its place on
    the work item: its own when it was judged wrong, else the one it was carrying. The newer run keeps it as
    `wrongBefore` (src/start.js), so investigating that incident again does not make the site forget the answer. A
    right answer replaced the same way is not carried: that only keeps Sherlog careful for longer. */
export const wrongLeftBy = (run) => (isOwn(run) && judgementOf(run)?.right === false ? run.updatedAt : run.wrongBefore) ?? null;

/** Whether Sherlog is being careful on this site (src/careful.js): {since, right, need} when the newest of its own
    answers judged wrong (on `since`) has fewer than RIGHT_TO_RELAX judged right after it, else null. Each is timed by
    its run's last save, which the judgement itself is. */
export function carefulOf(runs) {
  const judged = runs.flatMap((run) => {
    const own = isOwn(run) ? judgementOf(run) : null;
    return [...(own ? [{ at: run.updatedAt, right: own.right, issueKey: run.issueKey }] : []),
      ...(run.wrongBefore ? [{ at: run.wrongBefore, right: false, issueKey: run.issueKey }] : [])];
  }).sort((a, b) => b.at - a.at);
  const wrong = judged.findIndex((j) => !j.right); // newest first, so as many were judged right since
  return wrong >= 0 && wrong < RIGHT_TO_RELAX ? { since: judged[wrong].issueKey, right: wrong, need: RIGHT_TO_RELAX } : null;
}

/** Totals over finished runs; each count comes with what it is out of. */
export function summarize(runs) {
  const done = runs.filter((r) => r.phase === 'done');
  const lastDuel = [...done].filter((r) => r.duel?.score).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  const judged = done.map(judgementOf).filter(Boolean);
  const judgedBy = (by) => judged.filter((j) => j.by === by).length;
  return {
    finished: done.length,
    running: runs.filter((r) => !['done', 'failed'].includes(r.phase)).length,
    answered: done.filter((r) => r.verdict?.answer).length,
    handedOver: done.filter((r) => r.verdict && !r.verdict.answer && !r.verdict.nothing).length,
    nothingStoodOut: done.filter((r) => r.verdict?.nothing).length,
    // on the team's own incidents: after their rollback, did the outage stop?
    fixChecked: done.filter((r) => r.fixCheck).length,
    fixVerified: done.filter((r) => r.fixCheck?.cleared).length,
    fixDemo: done.filter((r) => r.fixCheck && r.demo).length, // Sherlog's replay of the demo outage: nobody's rollback
    fixPartly: done.filter((r) => r.fixCheck?.partly).length, // the symptoms stopped: said, never counted as verified
    duel: lastDuel ? lastDuel.duel.score : null,
    // where the truth is known (a lab drill, the demo store): was Sherlog's first suspect the real cause?
    truthKnown: done.filter((r) => r.truth).length,
    truthRight: done.filter((r) => r.truth?.aiRight).length,
    judged: judged.length,
    judgedRight: judged.filter((j) => j.right).length,
    judgedBy: { team: judgedBy('team'), fix: judgedBy('fix'), rollback: judgedBy('rollback') },
    rollbacksRequested: done.filter((r) => r.rollbackRequested).length,
    careful: carefulOf(runs),
  };
}

// --- the leader's view: how Sherlog has done here, in a few figures a person can repeat ------------------------------

/** Under this many judged verdicts, a share says too little to repeat. */
export const MIN_JUDGED = 10;
const Z95 = 1.96;

/** The Wilson score interval at 95% for `right` of `n`, as fractions: honest at small n and at 0 or n right, where
    the plain p ± z·se is not. Null when nothing was judged. */
export function wilson(right, n) {
  if (!n) return null;
  const p = right / n;
  const z2 = Z95 * Z95;
  const scale = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / scale;
  const half = (Z95 / scale) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/** The middle value, or the mean of the two middle ones; null for none. */
export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const MINUTE = 60_000;
const HOURS_SHOWN = 48; // up to two days in hours and minutes, then in days

/** A duration as a person says it: "under a minute", "4 min", "2 h 5 min", "3 days". */
export function durationWords(ms) {
  if (ms < MINUTE) return 'under a minute';
  const minutes = Math.round(ms / MINUTE);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < HOURS_SHOWN) return `${hours} h${rest ? ` ${rest} min` : ''}`;
  return `${Math.round(minutes / (60 * 24))} days`;
}

/** From each incident's creation in Jira (`created`, read with its summary) to Sherlog's verdict (when the finished
    run was kept: later writes, the team's word, a fix check or a review, keep that time). Only incidents investigated
    from monitoring or a file: a drill, a duel or the sample runs on any issue whenever someone asks. */
export function verdictTimes(runs) {
  return runs.filter((r) => r.phase === 'done' && worldOf(r) && Number.isFinite(r.created) && r.updatedAt >= r.created)
    .map((r) => ({ issueKey: r.issueKey, ms: r.updatedAt - r.created, demo: !!r.demo }));
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Each tile is a value, its label and what it is out of in words (`detail`), and `brief`, those words cut to what a
// dashboard gadget has room for (src/frontend/gadget.jsx).

function accuracyTile(t) {
  const label = 'Accuracy here';
  if (!t.judged) {
    return { label, value: 'Not judged yet', brief: "Counts the team's word and fix checks",
      detail: 'Answer "Was Sherlog right?" on an incident, or check the fix after a rollback: each one counts here.' };
  }
  const by = [[t.judgedBy.team, "the team's word"], [t.judgedBy.fix, 'fix checks'], [t.judgedBy.rollback, 'lab rollbacks']]
    .filter(([n]) => n).map(([n, what]) => `${what} on ${n}`).join(', ');
  const [lo, hi] = wilson(t.judgedRight, t.judged).map((x) => Math.round(100 * x));
  const few = t.judged < MIN_JUDGED;
  const spread = few ? `Too few to say yet: under ${MIN_JUDGED} judged.` : `Likely between ${lo}% and ${hi}% of the time (a 95% interval).`;
  return { label, value: `${t.judgedRight} of ${t.judged} right`, detail: `${spread} Judged by ${by}.`,
    brief: few ? `Too few to say yet: under ${MIN_JUDGED} judged` : `Likely ${lo}% to ${hi}% (95% interval)` };
}

function speedTile(runs) {
  const label = 'Incident to verdict (median)';
  const times = verdictTimes(runs);
  if (!times.length) {
    return { label, value: 'No incidents timed yet', brief: 'From creation in Jira to the verdict',
      detail: "Timed from an incident's creation in Jira to Sherlog's verdict, for incidents investigated from monitoring or a file." };
  }
  const slowest = times.reduce((a, b) => (b.ms > a.ms ? b : a));
  const demos = times.filter((x) => x.demo).length;
  return { label, value: durationWords(median(times.map((x) => x.ms))), brief: `Over ${plural(times.length, 'incident')}`,
    detail: `Slowest ${durationWords(slowest.ms)}, ${slowest.issueKey}. Timed from the incident's creation in Jira to Sherlog's verdict, `
      + `over ${plural(times.length, 'incident')} from monitoring or a file${demos ? `, ${demos} of them a demo` : ''}.` };
}

const handOverTile = (t) => ({ label: 'Handed to a person', value: `${t.handedOver} of ${t.finished}`,
  brief: `Named the cause on its own in ${t.answered}`,
  detail: `Sherlog named the cause on its own in ${t.answered}${t.nothingStoodOut ? `; nothing stood out in ${t.nothingStoodOut}` : ''}. `
    + (t.careful ? `${carefulNote(t.careful)} It also hands over when its evidence fails the check.`
      : 'It hands over when under 80% sure, or when its evidence fails the check.') });

function fixTile(t) {
  const label = 'Fixes verified';
  const requested = t.rollbacksRequested ? `${plural(t.rollbacksRequested, 'rollback')} requested through Sherlog`
    : 'No rollback requested through Sherlog yet';
  if (!t.fixChecked) {
    return { label, value: 'None checked yet', brief: 'Checked once a rollback is done',
      detail: `${requested}. A fix is checked once its rollback request is done.` };
  }
  const after = t.fixDemo === t.fixChecked ? "In the demo store's replay"
    : `After the team's rollback${t.fixDemo ? ` (${t.fixDemo} in the demo store's replay)` : ''}`;
  return { label, value: `${t.fixVerified} of ${t.fixChecked}`, brief: after,
    detail: `${after}. ${requested}${t.fixPartly ? `; symptoms stopped in ${t.fixPartly}, not verified` : ''}.` };
}

/** The leader's row: how often Sherlog was right here, how fast, how often a person took over, and whether the fixes
    held. Each tile a value and what it is out of, in words; none while nothing has finished. */
export function valueTiles(runs) {
  const t = summarize(runs);
  if (!t.finished) return [];
  return [accuracyTile(t), speedTile(runs), handOverTile(t), fixTile(t)];
}

// ponytail: the most incident keys the gadget lists as waiting on a fix check; the rest are counted
export const MAX_WAITING_SHOWN = 10;

/** The dashboard gadget's figures (src/frontend/gadget.jsx), from the same runs as the dashboard, each with what Jira
    said of its work item (`open`: not in a Done-category status): the leader's tiles, and the open incidents whose
    answer from monitoring waits on its fix check, as the resolve gate and the deploy guard see them (needsFixCheck),
    newest first, at most MAX_WAITING_SHOWN of them and how many more. */
export function gadgetOf(runs) {
  const waiting = runs.filter((r) => r.open && needsFixCheck(r)).map((r) => r.issueKey);
  return { tiles: valueTiles(runs).map(({ label, value, brief }) => ({ label, value, brief })), finished: summarize(runs).finished,
    waiting: waiting.slice(0, MAX_WAITING_SHOWN), more: Math.max(0, waiting.length - MAX_WAITING_SHOWN) };
}

/** Services named as the root cause of more than one finished incident, from the same runs and in the same world as
    "Seen before" (src/seen-before.js): how many times, and how often a fix check found the fix cleared it. */
export function repeatCulprits(runs) {
  const groups = new Map();
  for (const r of runs.filter((x) => x.phase === 'done' && worldOf(x) && provenRootOf(x))) {
    const key = `${worldOf(r)} ${rootOf(r)}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.values()].filter((g) => g.length > 1)
    .map((g) => ({ service: rootOf(g[0]), demo: worldOf(g[0]) === 'demo', times: g.length,
      // a fix that another service's rollback brought is not this root cause's fix
      checked: g.filter((r) => r.fixCheck).length, cleared: g.filter((r) => r.fixCheck?.cleared && !r.fixCheck.named).length }))
    .sort((a, b) => b.times - a.times || Number(a.demo) - Number(b.demo) || a.service.localeCompare(b.service));
}

/** "checkout: root cause of 3 incidents · the fix cleared it 1 of 2 times it was checked". */
export const culpritLine = (c) => `${c.service}${c.demo ? ' (demo shop)' : ''}: root cause of ${c.times} incidents · `
  + (c.checked ? `the fix cleared it ${c.cleared} of ${plural(c.checked, 'time')} it was checked` : 'no fix checked yet');

/** The lab's and the demo's runs, said apart from the team's: where the truth is known, and the last duel. */
export function practiceLine(t) {
  const parts = [
    t.truthKnown ? ` the first suspect was right in ${t.truthRight} of ${t.truthKnown} lab drills and demos where the truth is known.` : '',
    t.duel ? ` Sherlog vs Moriarty: ${t.duel.sherlog} : ${t.duel.moriarty}.` : '',
  ].join('');
  return parts ? `Practice:${parts}` : null;
}

/** "4 investigations finished, 1 running now." */
export const countLine = (t) => `${plural(t.finished, 'investigation')} finished${t.running ? `, ${t.running} running now` : ''}.`;

function what(run) {
  if (run.kind === 'drill') return `Drill: ${run.service} · ${run.fault}`;
  if (run.kind === 'moriarty') return 'Moriarty duel';
  if (run.kind === 'sample') return 'Sample outage';
  if (run.kind === 'monitoring') return run.demo ? 'Demo monitoring' : 'Your monitoring';
  return 'Attached telemetry';
}

function verdictText(run) {
  if (run.phase === 'failed') return 'Failed';
  if (run.phase !== 'done') return 'Working…';
  const v = run.verdict || {};
  const top = v.causes?.[0];
  if (v.answer) return `${v.answer} · ${sureFor(run, top?.confidence)}`;
  if (v.nothing) return 'Nothing stands out';
  return `Handed to a person${top ? ` · first suspect ${top.service}` : ''}`;
}

/** What the team said; for the lab and the demo, which know the truth, whether Sherlog's first suspect matched it. */
function teamText(run) {
  const lab = LAB.has(run.kind);
  if (lab || run.demo) {
    const who = lab ? 'lab' : 'demo';
    if (!run.truth) return `The ${who} knows the truth`;
    return `${run.truth.aiRight ? 'Right' : 'Missed'}: the ${who} broke ${run.truth.root}`;
  }
  if (run.phase !== 'done') return 'No verdict yet';
  if (!run.feedback) return 'Not judged yet';
  return run.feedback.right ? 'Confirmed' : `Corrected${run.feedback.cause ? `: ${run.feedback.cause}` : ''}`;
}

function fixText(fix) {
  if (fix.cleared) return 'Fix verified';
  return fix.partly ? 'Symptoms stopped' : 'Fix did not clear it';
}

/** The proof, or why there is none yet. */
function proofText(run) {
  if (run.rollback) return run.rollback.proves ? 'Outage stopped' : 'Outage kept going';
  if (run.fixCheck) return fixText(run.fixCheck);
  if (run.phase === 'failed') return 'No verdict';
  if (run.phase !== 'done') return 'Waiting for the verdict';
  if (run.verdict?.nothing) return 'Nothing to roll back';
  if (!run.verdict?.answer) return 'Handed to a person';
  if (LAB.has(run.kind)) return 'The lab did not roll back';
  if (run.kind === 'sample') return 'A sample: nothing to roll back';
  return run.rollbackRequested ? 'Rollback requested, fix not checked yet' : 'No rollback yet';
}

/** One table row: what was run, the verdict, the proof, what the team said, the review, each in words. `checked`: a
    rollback or a fix check gave the proof; `partly`: the proof is that the outage's symptoms stopped after the team's
    rollback, which is not a proof. */
export function toRow(run) {
  const done = run.phase === 'done';
  return {
    issueKey: run.issueKey, what: what(run), verdict: verdictText(run), answered: !!run.verdict?.answer,
    proof: proofText(run), checked: !!(run.rollback || run.fixCheck),
    proved: !!(run.rollback?.proves || run.fixCheck?.cleared), partly: !run.rollback && !!run.fixCheck?.partly,
    team: teamText(run), review: run.pirUrl ?? null,
    reviewText: run.pirUrl ? 'Open' : done ? 'Not written yet' : 'No verdict yet', when: run.updatedAt ?? 0,
  };
}

/** The verdict as the issue property `sherlog.verdict`, indexed for JQL: `sherlogState = answered` (or handed_over,
    nothing_stands_out), `sherlogRoot = payments`, `sherlogProof = fix_failed` (or fix_verified, symptoms_stopped,
    rollback_stopped, rollback_failed, none). Searchable, never trusted: app storage
    is the record. */
export function propertyOf(run) {
  const v = run?.verdict || {};
  const top = v.causes?.[0];
  let state = 'investigating';
  if (run?.phase === 'failed') state = 'failed';
  else if (run?.phase === 'done') state = v.answer ? 'answered' : v.nothing ? 'nothing_stands_out' : 'handed_over';
  let proof = 'none';
  if (run?.fixCheck) proof = run.fixCheck.cleared ? 'fix_verified' : run.fixCheck.partly ? 'symptoms_stopped' : 'fix_failed';
  else if (run?.rollback) proof = run.rollback.proves ? 'rollback_stopped' : 'rollback_failed';
  return { state, root: v.answer || '', suspect: top?.service || '', confidence: Math.round(100 * (top?.confidence || 0)),
    proof, kind: run?.kind || '' };
}
