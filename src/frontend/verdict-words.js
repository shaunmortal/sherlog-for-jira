// The issue panel's verdict in plain words: the checks it passed, the next step of the incident loop, and each
// read-only call as a person reads it. Plain values only, so this is tested without Forge.

import { canRequestRollback } from '../rollback.js';

const METRIC_WORDS = { latency_ms: 'latency', error_rate: 'error rate', cpu: 'CPU', cpu_pct: 'CPU', memory: 'memory', memory_mb: 'memory' };
const metricWord = (m) => METRIC_WORDS[m] || m;
const capital = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** "claude-opus-5-5" as "Claude Opus". */
export const modelName = (id) => `Claude ${capital(String(id || '').split('-')[1] || 'Opus')}`;

/** The hand-over from the cheap model to the strong one, if this run had one. */
const handoffOf = (run) => run.handoffs?.[0] || (run.verdict?.route?.length > 1
  ? { from: run.verdict.route[0], to: run.verdict.route.at(-1) } : null);

const pass = (label) => ({ label, ok: true });
const fail = (label) => ({ label, ok: false });

/** What the verdict passed, as short labels: ok true (passed), false (failed) or null (a fact, neither). */
export function checksOf(run) {
  const v = run.verdict || {};
  const top = v.causes?.[0];
  const checks = [];
  if (top) checks.push(top.verified ? pass('Citations checked by code') : fail('A citation failed the check'));
  const n = v.blast?.abnormal?.length || 0;
  const k = v.blast?.explained?.length || 0;
  const all = { 1: 'Explains the only abnormal service', 2: 'Explains both abnormal services' }[n] || `Explains all ${n} abnormal services`;
  if (n && k >= n) checks.push(pass(all));
  else if (n) checks.push({ label: `Explains ${k} of ${n} abnormal services`, ok: null });
  if (run.rollback) checks.push(run.rollback.proves ? pass('Rollback stopped the outage') : fail('Rollback did not stop the outage'));
  if (run.fixCheck) checks.push(run.fixCheck.cleared ? pass('Fix verified') : fail('Fix did not clear it'));
  const handoff = handoffOf(run);
  if (handoff) checks.push(pass(`Re-checked by ${modelName(handoff.to)}`));
  return checks;
}

/** Why a second model looked: "Checked twice: Claude Haiku's first answer did not stand (…), so Claude Opus …". */
export function routeLine(run) {
  const h = handoffOf(run);
  if (!h) return null;
  const why = h.reason ? ` (${h.reason})` : '';
  return `Checked twice: ${modelName(h.from)}'s first answer did not stand${why}, so ${modelName(h.to)} investigated afresh.`;
}

/** While Claude investigates, from the trail saved so far: "3 read-only calls so far · Claude Opus is re-checking". */
export function progressLine(run) {
  const calls = run.phase === 'investigating' ? run.trail?.length : 0;
  if (!calls) return null;
  const handoff = run.handoffs?.at(-1);
  return `${calls} read-only call${calls === 1 ? '' : 's'} so far${handoff ? ` · ${modelName(handoff.to)} is re-checking` : ''}`;
}

/** The incident loop's next step: request a rollback, verify the fix, write the review, or nothing left. */
export function nextStepOf(run) {
  // the team said the answer was wrong: rolling it back is not the next step
  if (canRequestRollback(run) && run.feedback?.right !== false) return 'rollback';
  if (run.rollbackKey && run.kind === 'monitoring' && !run.fixCheck?.cleared) return 'verify';
  return run.pirUrl ? 'done' : 'review';
}

/** "get_metric(payments, latency_ms)" as its name and arguments. */
function parseCall(call) {
  const m = /^(\w+)\((.*)\)$/.exec(String(call || ''));
  return m ? { name: m[1], args: m[2].split(', ').filter(Boolean) } : { name: null, args: [] };
}

/** One read-only call in plain words: "Read the latency of payments". Unknown shapes stay as they came. */
export function readOf(call) {
  const { name, args } = parseCall(call);
  // ponytail: args arrive in the model's order; a known metric first means it sent them swapped
  const [service, metric] = METRIC_WORDS[args[0]] ? [args[1], args[0]] : args;
  if (name === 'top_anomalies') return 'Ranked every service by how far it moved from normal';
  if (name === 'get_metric') return `Read the ${metricWord(metric)} of ${service}`;
  if (name === 'get_logs') return `Read the warnings and errors ${service} logged`;
  if (name === 'get_dependencies') return `Checked what ${service} calls, and what calls it`;
  return String(call || 'An unknown call');
}

/** "t-30s" as "30 s before the alarm". */
function sinceWords(t) {
  const s = Number(t);
  if (!s) return 'the alarm';
  return s < 0 ? `${-s} s before the alarm` : `${s} s after the alarm`;
}

/** @type {[RegExp, (m: RegExpExecArray) => string][]} */
const SAW = [
  // get_metric: "normal 67 ± 5; now 116; z over the alarm window +28.8; abnormal since t-30s"
  [/^normal (\S+) ± \S+; now (\S+); z over the alarm window \S+; (?:abnormal since t([+-]?\d+)s|(not abnormal now))/,
    (m) => `Normal ${m[1]}, now ${m[2]}: ${m[4] ? 'not abnormal now' : `abnormal since ${sinceWords(m[3])}`}`],
  // top_anomalies: "recommend  memory  z= +28.8   normal 380 -> now 625"
  [/^(\S+)\s+(\S+)\s+z=\s*\S+\s+normal (\S+) -> now (\S+)/, (m) => `Most abnormal: the ${metricWord(m[2])} of ${m[1]}, normal ${m[3]}, now ${m[4]}`],
  // get_logs: "12 WARN/ERROR and 30 INFO lines in the last 10 min; newest 8:"
  [/^(\d+) WARN\/ERROR and \d+ INFO lines in the last (\d+) min/, (m) => `${m[1]} warnings or errors in the last ${m[2]} min`],
  // get_dependencies: "recommend (memory z=+28.8)" or "recommend (normal)"
  [/^(\S+) \((?:normal|(\S+) z=\S+)\)$/, (m) => (m[2] ? `${m[1]}: its ${metricWord(m[2])} is abnormal` : `${m[1]}: normal`)],
];

/** What a call showed, in plain words where its shape is known; otherwise the line as it came. */
export function sawOf(saw) {
  const line = String(saw || '');
  for (const [pattern, words] of SAW) {
    const m = pattern.exec(line);
    if (m) return words(m);
  }
  return line;
}

/** Which suspects cite each call id, with whether plain code accepted that suspect. */
export function citedBy(causes) {
  const by = new Map();
  for (const c of causes || []) {
    for (const id of c.evidence || []) by.set(id, [...(by.get(id) || []), { service: c.service, verified: !!c.verified }]);
  }
  return by;
}

/** A ruled-out service's place in the outage: affected by the answer, abnormal on its own, or normal.
    @returns {{ label: string, appearance: 'moved' | 'removed' | 'default' }} */
export function roleOf(verdict, service) {
  if (verdict.blast?.explained?.includes(service)) return { label: `Affected by ${verdict.answer}`, appearance: 'moved' };
  if (verdict.blast?.abnormal?.includes(service)) return { label: 'Abnormal, not explained', appearance: 'removed' };
  return { label: 'Looked normal', appearance: 'default' };
}

/** A reason as a sentence: the engine writes them lower-case, to follow "Why not X:". */
export const sentence = capital;

const METRIC_IDS = new RegExp(`\\b(${Object.keys(METRIC_WORDS).join('|')})\\b`, 'g');

/** An engine reason as a person reads it: a sentence, with metric ids such as latency_ms in words. */
export const reasonWords = (text) => sentence(String(text || '').replace(METRIC_IDS, (id) => METRIC_WORDS[id]));

// as report.js words them for the comment
export function rollbackWords(rb) {
  if (!rb) return null;
  const still = rb.stillAlarming?.length ? ` (still alarming: ${rb.stillAlarming.join(', ')})` : '';
  return rb.proves ? `Sherlog rolled back ${rb.service} on the running system, and the outage stopped.`
    : `Sherlog rolled back ${rb.service} on the running system, and the outage kept going${still}.`;
}

export function truthWords(t) {
  if (!t) return null;
  return `${t.root} (${t.fault})${t.decoy ? `, with a harmless decoy on ${t.decoy}` : ''}.`;
}

export function duelWords(d) {
  if (!d) return null;
  const score = `Duels so far: Sherlog ${d.score?.sherlog ?? 0}, Moriarty ${d.score?.moriarty ?? 0}.`;
  if (d.sherlogWon) return `Sherlog beat Moriarty. ${score}`;
  if (d.handedOver && d.suspectRight) {
    return `Moriarty wins this one: Sherlog's first suspect was right, but under 80% sure it handed the call to a person. ${score}`;
  }
  return `Moriarty wins this one. ${score}`;
}

// --- the no-AI first look and the root cause's worst reading, as src/evidence.js keeps them ------------------------

// the shop's and the demo store's metrics have units Sherlog knows, and an error rate is a share of requests, shown
// as a percentage; a team's own cpu and memory are on that team's scale, so they stay bare numbers
const SHOWN = { latency_ms: { unit: 'ms' }, cpu_pct: { unit: '%' }, memory_mb: { unit: 'MB' }, error_rate: { unit: '%', times: 100 } };
const SHOWN_DIGITS = 3;
const shown = (metric, value) => Number((value * (SHOWN[metric]?.times || 1)).toPrecision(SHOWN_DIGITS));

/** A level with its unit where Sherlog knows it: "625 MB", "31%", "250". */
function level(metric, value) {
  const unit = SHOWN[metric]?.unit;
  return `${shown(metric, value)}${unit === '%' ? '%' : unit ? ` ${unit}` : ''}`;
}

/** The first look's suspects, one line each: "1. recommend: memory about 625 MB, normally 380 MB". */
export function firstLookLines(firstLook) {
  return (firstLook?.suspects || []).map((s, i) => (
    `${i + 1}. ${s.service}: ${metricWord(s.metric)} about ${level(s.metric, s.now)}, normally ${level(s.metric, s.normal)}`));
}

/** How the first look ranked its suspects. */
export const firstLookBy = (firstLook) => (firstLook?.by === 'graph'
  ? 'Ranked by how many of the abnormal services each one could explain through the call graph.'
  : 'Ranked by how far each service moved from its normal.');

/** On a finished run: whether Claude's verdict agreed with the no-AI first look, or overruled it. */
export function firstLookVersus(run) {
  const first = run.firstLook?.suspects?.[0]?.service;
  const v = run.verdict;
  if (!first || !v) return null;
  const rules = `Plain rules, with no AI, put ${first} first`;
  if (v.answer === first) return `${rules}. Claude agreed, and plain code checked its citations.`;
  if (v.answer) {
    const why = v.why_not?.[first];
    return `${rules}. Claude overruled them and named ${v.answer}: the first suspect by plain rules is sometimes only a `
      + `victim of the real cause.${why ? ` Why not ${first}? ${reasonWords(why)}.` : ''}`;
  }
  const top = v.causes?.[0]?.service;
  const suspected = !top ? 'named no suspect' : top === first ? 'suspected it too' : `suspected ${top} instead`;
  return `${rules}. Claude ${suspected}, and handed the decision to a person.`;
}

const OUTLINE_SECONDS = 25; // each of an outline's 24 points is the mean of 25 s
const minuteMark = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

/** "Memory of recommend (MB)": what the chart draws, with its unit where Sherlog knows it. */
export function readingTitle(reading) {
  const unit = SHOWN[reading.metric]?.unit;
  return `${capital(metricWord(reading.metric))} of ${reading.service}${unit ? ` (${unit})` : ''}`;
}

/** The chart's rows, one per point: the incident's 10 minutes and, once the fix was checked on the team's own store,
    the 10 minutes read then, on the same minute marks so the two lines lie over each other. */
export function chartRows(reading) {
  const line = (points, when) => (points || []).map((value, i) => (
    { minute: minuteMark(i * OUTLINE_SECONDS), value: shown(reading.metric, value), when }));
  return [...line(reading?.before, 'During the incident'), ...line(reading?.after, 'After the rollback')];
}

/** The chart in words, its text alternative: "Memory of recommend rose from about 380 MB to 625 MB during the
    incident's 10 minutes. After the rollback it read about 382 MB." Null when there is nothing to draw. */
export function readingSentence(reading, fixCheck) {
  if (!reading?.before?.length) return null;
  const { service, metric, normal, before, after } = reading;
  const peak = Math.max(...before);
  const during = peak > normal ? `rose from about ${level(metric, normal)} to ${level(metric, peak)}` : `stayed near ${level(metric, normal)}`;
  let then = '';
  if (after?.length) then = ` After the rollback it read about ${level(metric, after.at(-1))}.`;
  else if (fixCheck?.method === 'replay') then = ' The demo store proves a fix by replaying the outage, which gives no readings to draw after it.';
  return `${capital(metricWord(metric))} of ${service} ${during} during the incident's 10 minutes.${then}`;
}
