// Every Sherlog run on the site, as the dashboard shows it: totals that say what they are out of, and one row per
// issue. Plain values only, so this is tested without Forge.

import { sureWords } from './calibration.js';

const LAB = new Set(['drill', 'moriarty']);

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
  const root = v.answer ?? top?.service;
  return {
    issueKey: key.replace(/^run:/, ''), kind: run.kind, phase: run.phase, service: run.service ?? null,
    metric: root ? rootMetric(run, root) : null,
    fault: run.fault ?? null, demo: !!run.demo, updatedAt: run.updatedAt ?? 0, pirUrl: run.pirUrl ?? null, feedback: run.feedback ?? null,
    verdict: run.verdict ? { answer: v.answer ?? null, escalation: v.escalation ?? null, ...(v.nothing ? { nothing: true } : {}),
      causes: top ? [{ service: top.service, confidence: top.confidence ?? null }] : [] } : null,
    rollback: run.rollback ? { service: run.rollback.service, proves: !!run.rollback.proves } : null,
    duel: run.duel?.score ? { score: run.duel.score } : null,
    truth: run.truth ? { root: run.truth.root, aiRight: !!run.truth.aiRight } : null,
    fixCheck: run.fixCheck ?? null,
  };
}

/** Totals over finished runs; each count comes with what it is out of. */
export function summarize(runs) {
  const done = runs.filter((r) => r.phase === 'done');
  const rolled = done.filter((r) => r.rollback);
  const reviewed = done.filter((r) => r.feedback);
  const lastDuel = [...done].filter((r) => r.duel?.score).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  return {
    finished: done.length,
    running: runs.filter((r) => !['done', 'failed'].includes(r.phase)).length,
    answered: done.filter((r) => r.verdict?.answer).length,
    handedOver: done.filter((r) => r.verdict && !r.verdict.answer && !r.verdict.nothing).length,
    nothingStoodOut: done.filter((r) => r.verdict?.nothing).length,
    rolledBack: rolled.length,
    proved: rolled.filter((r) => r.rollback.proves).length,
    // on the team's own incidents: after their rollback, did the outage stop?
    fixChecked: done.filter((r) => r.fixCheck).length,
    fixVerified: done.filter((r) => r.fixCheck?.cleared).length,
    fixPartly: done.filter((r) => r.fixCheck?.partly).length, // the symptoms stopped: said, never counted as verified
    reviewed: reviewed.length,
    confirmed: reviewed.filter((r) => r.feedback.right).length,
    duel: lastDuel ? lastDuel.duel.score : null,
    // where the truth is known (a lab drill, the demo store): was Sherlog's first suspect the real cause?
    truthKnown: done.filter((r) => r.truth).length,
    truthRight: done.filter((r) => r.truth?.aiRight).length,
  };
}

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
  if (v.answer) return `${v.answer} · ${sureWords(top?.confidence)}`;
  if (v.nothing) return 'Nothing stands out';
  return `Handed to a person${top ? ` · first suspect ${top.service}` : ''}`;
}

function teamText(run) {
  if (LAB.has(run.kind)) return 'n/a: the lab knows the truth';
  if (run.demo) return 'n/a: the demo knows the truth';
  if (!run.feedback) return 'Not reviewed';
  return run.feedback.right ? 'Confirmed' : `Corrected${run.feedback.cause ? `: ${run.feedback.cause}` : ''}`;
}

function fixText(fix) {
  if (fix.cleared) return 'Fix verified';
  return fix.partly ? 'Symptoms stopped' : 'Fix did not clear it';
}

/** One table row: what was run, the verdict, the proof, what the team said, the review. `partly`: the proof is that
    the outage's symptoms stopped after the team's rollback, which is not a proof. */
export function toRow(run) {
  return {
    issueKey: run.issueKey, what: what(run), verdict: verdictText(run), answered: !!run.verdict?.answer,
    proof: run.rollback ? (run.rollback.proves ? 'Outage stopped' : 'Outage kept going') : run.fixCheck ? fixText(run.fixCheck) : 'n/a',
    proved: !!(run.rollback?.proves || run.fixCheck?.cleared), partly: !run.rollback && !!run.fixCheck?.partly,
    team: teamText(run), review: run.pirUrl ?? null, when: run.updatedAt ?? 0,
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
