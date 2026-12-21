// The verdict in plain words, for the issue panel and the comment (src/report.js): its one line, the checks it
// passed, the next step of the incident loop, and each read-only call as a person reads it. Plain values only, so
// this is tested without Forge.

import { sureWords } from '../calibration.js';
import { carefulWhy, raised } from '../careful.js';
import { deployedWhen } from '../deploys.js';
import { CALM_Z, MEASURED, WEAK_Z } from '../nothing-stands-out.js';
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

/** How much of the outage the answer explains, to follow "explains": "all 4 abnormal services", "the only abnormal
    service", "2 of the 4 abnormal services", "no abnormal service". Null when nothing was abnormal. */
export function explainsWords(blast) {
  const n = blast?.abnormal?.length || 0;
  if (!n) return null;
  const k = blast.explained?.length || 0;
  if (!k) return 'no abnormal service';
  if (k < n) return `${k} of the ${n} abnormal services`;
  return { 1: 'the only abnormal service', 2: 'both abnormal services' }[n] || `all ${n} abnormal services`;
}

/** What the verdict passed, as short labels: ok true (passed), false (failed) or null (a fact, neither). */
export function checksOf(run) {
  const v = run.verdict || {};
  const top = v.causes?.[0];
  const checks = [];
  if (top) checks.push(top.verified ? pass('Evidence checked by code') : fail('Evidence failed the code check'));
  const n = v.blast?.abnormal?.length || 0;
  const k = v.blast?.explained?.length || 0;
  if (n) checks.push({ label: `Explains ${explainsWords(v.blast)}`, ok: k >= n ? true : null });
  checks.push(...proofOf(run));
  const handoff = handoffOf(run);
  const strong = handoff && modelName(handoff.to);
  if (handoff) checks.push(v.unreached ? fail(`Not re-checked: ${strong} could not be reached`) : pass(`Re-checked by ${strong}`));
  return checks;
}

/** The fix check as a check: verified, or not; the outage's symptoms stopping is neither, a fact to look into. */
function fixCheckOf(fix) {
  if (fix.cleared) return pass('Fix verified');
  return fix.partly ? { label: 'Symptoms stopped, fix not verified', ok: null } : fail('Fix did not clear it');
}

/** What rolling the answer back found, as checks: in Sherlog's lab, and after the team's own rollback. */
const proofOf = (run) => [
  run.rollback && (run.rollback.proves ? pass('Rollback stopped the outage') : fail('Rollback did not stop the outage')),
  run.fixCheck && fixCheckOf(run.fixCheck),
].filter(Boolean);

/** The side glance's one line, beside its lozenge: for a root cause, how sure, that plain code checked its evidence
    and what rolling it back found; otherwise the verdict's own line. The panel has the rest. */
export function glanceLine(run) {
  const v = run.verdict || {};
  if (!v.answer) return decisionOf(run).why;
  const found = proofOf(run).map((c) => c.label[0].toLowerCase() + c.label.slice(1));
  return [capital(sureFor(run, v.causes?.[0]?.confidence)), 'evidence checked', ...found].join(' · ');
}

/** Why a second model looked: "Checked twice: Claude Haiku's first answer did not stand (…), so Claude Opus …", or
    that it could not be reached, so a person decides. */
export function routeLine(run) {
  const h = handoffOf(run);
  if (!h) return null;
  const why = h.reason ? ` (${h.reason})` : '';
  if (run.verdict?.unreached) {
    return `${modelName(h.from)}'s first answer did not stand${why}, and ${modelName(h.to)} could not be reached to investigate `
      + 'afresh, so a person decides.';
  }
  return `Checked twice: ${modelName(h.from)}'s first answer did not stand${why}, so ${modelName(h.to)} investigated afresh.`;
}

/** Whether the verdict is outside what "how sure" was measured on, and says so (src/calibration.js OUTSIDE_RECORD)
    in place of quoting it: its run's last minute read showed no service's latency or error rate abnormal
    (src/run.js runLocal), and it names a suspect whose record it would quote. */
export const outsideRecord = (run) => !!run.quietLastMinute && !!run.verdict?.causes?.length;

/** Whether plain code found that the first suspect's cited calls do not show it abnormal. */
export const unproven = (run) => run.verdict?.causes?.[0]?.verified === false;

/** How sure, in words: the band of the stated confidence. Where a band has no record to claim, "likely" or "very
    likely" is not said: "not proven" for a suspect whose evidence failed the code check (in every measured run such a
    one came as "unsure"), "not measured here" on a run outside what the bands were measured on (outsideRecord). */
export const UNMEASURED = 'not measured here';
export const UNPROVEN = 'not proven';
export function sureFor(run, confidence) {
  const words = sureWords(confidence);
  if (words === 'unsure') return words;
  if (unproven(run)) return UNPROVEN;
  return outsideRecord(run) ? UNMEASURED : words;
}

/** In place of what "how sure" has meant, for a suspect that is not proven. */
export const UNPROVEN_RECORD = 'The model was sure, but plain code found that the calls it cites do not show this service abnormal, so '
  + 'its sureness is not passed on.';

/** On a hand-over whose first suspect's evidence failed the code check: the service plain rules put first, when it is
    another one; else null. */
export function rulesInstead(run) {
  const rules = run.firstLook?.suspects?.[0]?.service;
  return !run.verdict?.answer && unproven(run) && rules && rules !== run.verdict.causes[0].service ? rules : null;
}
export const RULES_FIRST = 'plain rules, with no AI, put it first';

/** That, in the side glance's one short line; the panel says why. */
export const OUTSIDE_GLANCE = "Outside Sherlog's measured record: check before acting.";

/** While Claude investigates, from the trail saved so far: "3 read-only calls so far · Claude Opus is re-checking". */
export function progressLine(run) {
  const calls = run.phase === 'investigating' ? run.trail?.length : 0;
  if (!calls) return null;
  const handoff = run.handoffs?.at(-1);
  return `${calls} read-only call${calls === 1 ? '' : 's'} so far${handoff ? ` · ${modelName(handoff.to)} is re-checking` : ''}`;
}

/** The incident loop's next step: investigate anyway when nothing stood out, request a rollback, verify the fix,
    write the review, or nothing left. */
export function nextStepOf(run) {
  if (run.verdict?.nothing && !run.pirUrl) return 'anyway';
  // the team said the answer was wrong: rolling it back is not the next step
  if (canRequestRollback(run) && run.feedback?.right !== false) return 'rollback';
  if (run.rollbackKey && run.kind === 'monitoring' && !run.fixCheck?.cleared) return 'verify';
  return run.pirUrl ? 'done' : 'review';
}

/** A line in plain words by the first pattern of `table` it matches; otherwise the line as it came.
    @param {[RegExp, (m: RegExpExecArray) => string][]} table */
function reword(table, line) {
  for (const [pattern, words] of table) {
    const m = pattern.exec(line);
    if (m) return words(m);
  }
  return line;
}

/** @type {[RegExp, (m: RegExpExecArray) => string][]} */
const HANDOVER = [ // the engine's reasons (escalation in src/engine/tools.js)
  // the model's own number is said with the first suspect, where the comment names it
  [/^confidence \S+ is below (\S+)$/, (m) => `the model was under ${m[1]} sure, so Sherlog names no cause`],
  [/^top suspect failed verification \((.*)\)$/s, (m) => `the code check of the first suspect's evidence failed (${m[1]})`],
  [/^no suspects submitted$/, () => 'Claude named no suspect'],
];

/** Why Sherlog handed the incident to a person, in plain words and lower-case, to follow "Handed to a person:". */
export function handoverWhy(escalation, careful = null) {
  const why = reword(HANDOVER, String(escalation || 'no verified answer'));
  return careful && raised(escalation) ? `${why}. ${carefulWhy(careful)}` : why;
}

// --- nothing stands out (src/nothing-stands-out.js): the alarm fired, but its readings look like a quiet window's ---

/** Why nothing stands out, lower-case, to follow "Nothing stands out:". */
export function quietWhy(nothing) {
  const strongest = `the strongest reading, the ${metricWord(nothing.metric)} of ${nothing.service}, is ${nothing.z} standard `
    + 'deviations above its healthy level';
  return nothing.why === 'calm'
    ? `no service's latency or error rate is abnormal in the last minute, and ${strongest}, under ${CALM_Z}`
    : `${strongest}, under ${WEAK_Z}`;
}

/** When Sherlog says nothing stands out, and what that has meant on recordings held out when the rule was set. */
export const QUIET_RECORD = `Sherlog says nothing stands out, and does not ask Claude, when the strongest reading is under ${WEAK_Z} `
  + `standard deviations above its healthy level, or under ${CALM_Z} with no service's latency or error rate abnormal in the `
  + `last minute. On recordings held out when that rule was set, it said so for ${MEASURED.quiet.stopped} of ${MEASURED.quiet.of} `
  + `quiet windows where the alarm fired, and wrongly for ${MEASURED.real.stopped} of ${MEASURED.real.of} benchmark outages.`;

/** Why the rule is off unless an admin turns it on: a start stated late puts the outage in the healthy minutes. */
export const LATE_RECORD = `That was with each outage's start stated exactly. Stated ${MEASURED.late.seconds} s late, so that the `
  + `healthy minutes already held the outage, it said so wrongly for ${MEASURED.late.stopped} of ${MEASURED.late.of}.`;

/** On a verdict a person asked for although nothing stood out: why its "how sure" may not hold. */
export const ANYWAY_NOTE = 'Nothing stood out in these readings, and a person asked Claude to investigate anyway. What "how '
  + 'sure" has meant was measured on outages where something did, so it may not hold here.';

/** The request that has Claude investigate the same 10 minutes of monitoring although nothing stood out. */
export const anywayRequest = (run) => ({ kind: 'monitoring', end: run.end, ...(run.demo ? { demoStore: true } : {}), anyway: true });

/** The verdict in one line, first of all: the cause and when it was deployed, how sure in words (`words` is the
    band, null with no suspect), and for a hand-over why, and which suspect to look at first. */
export function decisionOf(run) {
  const v = run.verdict || {};
  const top = v.causes?.[0];
  if (v.nothing) {
    return { cause: 'Nothing stands out', sure: null, words: null,
      why: `${sentence(quietWhy(v.nothing))}. Sherlog names no root cause and did not ask Claude.` };
  }
  const words = top ? sureFor(run, top.confidence) : null;
  const deployed = (service) => {
    const when = deployedWhen(run, service);
    return when ? `, deployed ${when}` : '';
  };
  if (v.answer) return { cause: `Root cause: ${v.answer}${deployed(v.answer)}`, sure: capital(words), words, why: null };
  const rules = rulesInstead(run);
  const first = rules ? ` Look at ${rules} first: ${RULES_FIRST}.` : top ? ` Look at ${top.service} first${deployed(top.service)}.` : '';
  return { cause: 'Handed to a person', sure: top ? `${top.service}: ${words}` : null, words,
    why: `${sentence(handoverWhy(v.escalation, run.careful))}.${first}` };
}

/** "get_metric(payments, latency_ms)" as its name and arguments. */
function parseCall(call) {
  const m = /^(\w+)\((.*)\)$/.exec(String(call || ''));
  return m ? { name: m[1], args: m[2].split(', ').filter(Boolean) } : { name: null, args: [] };
}

// ponytail: args arrive in the model's order; a known metric first means it sent them swapped
const serviceMetric = (args) => (METRIC_WORDS[args[0]] ? [args[1], args[0]] : args);

/** One read-only call in plain words: "Read the latency of payments". Unknown shapes stay as they came. */
export function readOf(call) {
  const { name, args } = parseCall(call);
  const [service, metric] = serviceMetric(args);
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
export const sawOf = (saw) => reword(SAW, String(saw || ''));

/** Which suspects cite each call id, with whether plain code accepted that suspect. */
export function citedBy(causes) {
  const by = new Map();
  for (const c of causes || []) {
    for (const id of c.evidence || []) by.set(id, [...(by.get(id) || []), { service: c.service, verified: !!c.verified }]);
  }
  return by;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** "a", "a and b", "a, b and c". */
const listOf = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : items[0]);
const BACKED = /^((?:c\d+, )*c\d+) shows? \S+ abnormal$/; // plain code's note on an accepted suspect (verifyCause in src/engine/tools.js)

/** The calls of `trail` that plain code found show `cause` abnormal: those its note names, never only those it cites. */
function backingOf(cause, trail) {
  const kept = new Set(trail.map((c) => c.id));
  return (BACKED.exec(cause?.verify_note || '')?.[1].split(', ') || []).filter((id) => kept.has(id));
}

/** What a call showed not abnormal, as its words name it: a service whose every reading is (its dependencies' first
    line), or one reading of it (get_metric); else null. */
function notAbnormal({ call, saw }) {
  const { name, args } = parseCall(call);
  if (name === 'get_dependencies' && /^\S+ \(normal\)$/.test(saw)) return args[0];
  if (name !== 'get_metric' || !/; not abnormal now$/.test(saw)) return null;
  const [service, metric] = serviceMetric(args);
  return `${service}'s ${metricWord(metric)}`;
}

/** The verdict's evidence in one line, under its own: how many of the read-only calls plain code found back the root
    cause, and how far its worst reading moved. Every figure is the run's own. Null without a root cause. */
export function evidenceLine(run) {
  const v = run.verdict || {};
  if (!v.answer) return null;
  const trail = run.trail || [];
  const k = backingOf(v.causes?.[0], trail).length;
  const r = run.reading;
  const moved = r?.now !== undefined;
  const parts = [ // the reading first, in the metric's own unit: what a person can picture
    moved && `${capital(metricWord(r.metric))} of ${v.answer} went from about ${level(r.metric, r.normal)} when healthy to ${level(r.metric, r.now)} just after the alarm`,
    k && `${k} of Sherlog's ${trail.length} read-only calls show${k === 1 ? 's' : ''} ${moved ? 'it' : v.answer} abnormal, ${k === 1 ? 'checked' : 'each checked'} by plain code`,
  ].filter(Boolean);
  return parts.length ? `${sentence(parts.join('; '))}.` : null;
}

/** The Evidence tab's calls in one line, above their table: how many, how many back each suspect (or that its
    citations failed plain code's check), and what the others showed not abnormal. Null when none were kept. */
export function callsLine(run) {
  const trail = run.trail || [];
  if (!trail.length) return null;
  const backed = (run.verdict?.causes || []).slice(0, 3).map((c) => [c, backingOf(c, trail)]);
  const vouched = new Set(backed.flatMap(([, ids]) => ids));
  const quiet = trail.filter((c) => !vouched.has(c.id)).map(notAbnormal).filter(Boolean);
  const parts = [
    ...backed.map(([c, ids]) => (!c.verified ? `${c.service}'s citations failed the check`
      : ids.length && `${ids.length} cited for ${c.service} show${ids.length === 1 ? 's' : ''} it abnormal`)),
    quiet.length && `${quiet.length} showed ${listOf([...new Set(quiet)])} not abnormal`,
  ].filter(Boolean);
  return `Sherlog made ${plural(trail.length, 'read-only call')}${parts.length ? `: ${parts.join('; ')}` : ''}.`;
}

/** A ruled-out service's place in the outage: affected by the answer, abnormal on its own, or normal.
    @returns {{ label: string, appearance: 'moved' | 'removed' | 'default' }} */
export function roleOf(verdict, service) {
  if (verdict.blast?.explained?.includes(service)) return { label: `Affected by ${verdict.answer}`, appearance: 'moved' };
  if (verdict.blast?.abnormal?.includes(service)) return { label: `Abnormal, not explained by ${verdict.answer}`, appearance: 'removed' };
  return { label: 'Looked normal', appearance: 'default' };
}

/** A reason as a sentence: the engine writes them lower-case, to follow "Why not X:". */
export const sentence = capital;

const METRIC_IDS = new RegExp(`\\b(${Object.keys(METRIC_WORDS).join('|')})\\b`, 'g');

/** Metric ids such as latency_ms in words: "payment error_rate" as "payment error rate". */
export const metricsInWords = (text) => String(text || '').replace(METRIC_IDS, (id) => METRIC_WORDS[id]);

/** An engine reason as a person reads it: a sentence, with metric ids in words. */
export const reasonWords = (text) => sentence(metricsInWords(text));

// the lab run's proof, truth and duel; the comment (src/report.js) says the truth and the duel in these words too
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
export function level(metric, value) {
  const unit = SHOWN[metric]?.unit;
  return `${shown(metric, value)}${unit === '%' ? '%' : unit ? ` ${unit}` : ''}`;
}

/** A reading by its name: "payment error rate". */
export const readingName = (r) => `${r.service} ${metricWord(r.metric)}`;

/** The first look's suspects, one line each: "1. recommend: memory about 625 MB, normally 380 MB". */
const TIER_SHOWN = 4; // boxes in one column of the picture, before "and 2 more"

/** The picture's title, saying what plain code checked: how many services look broken and how many of them trace back
    to the answer through the call graph, or once the fix is verified, that all are back to normal. */
function spreadTitle({ answer, blast }, fixed, rolledBack = answer) {
  const n = blast.abnormal.length;
  const k = blast.explained.length;
  const both = n === 2;
  if (fixed) return `With ${rolledBack} rolled back, ${both ? 'both' : `all ${n}`} services are back to normal.`;
  return `${n} services look broken, and ${k < n ? `${k} of them` : both ? 'both' : 'all of them'} trace back to ${answer}.`;
}

/** How the outage spread, for the picture under the verdict: the root cause, then the services it explains in columns,
    each a call further away and saying which service it calls on the way. Green only when the fix check found every
    reading back to normal. Null for a hand-over, an outage of one service, and a run that kept no spread. */
export function spreadOf(run) {
  const v = run.verdict || {};
  if (!v.answer || !v.spread?.length || !v.blast) return null;
  const fixed = run.fixCheck?.cleared === true;
  // the rollback that stopped the outage: the root cause's, unless the incident's chain of rollbacks ended on another
  const rolledBack = (fixed && run.fixCheck.service) || v.answer;
  const back = (service) => (service === rolledBack ? 'Rolled back' : 'Back to normal');
  const tiers = [...new Set(v.spread.map((s) => s.hops))].map((hops) => {
    const tier = v.spread.filter((s) => s.hops === hops);
    const shown = tier.slice(0, TIER_SHOWN).map((s) => ({ service: s.service, says: fixed ? back(s.service) : `Calls ${s.via}` }));
    const more = tier.length - shown.length;
    const via = [...new Set(tier.slice(TIER_SHOWN).map((s) => s.via))];
    return more ? [...shown, { service: `and ${more} more`, says: fixed ? 'Back to normal' : `Call ${listOf(via)}` }] : shown;
  });
  const others = v.blast.abnormal.filter((s) => s !== v.answer && !v.blast.explained.includes(s));
  return {
    title: spreadTitle(v, fixed, rolledBack), cause: { service: v.answer, says: fixed ? back(v.answer) : 'Root cause' }, tiers, fixed,
    others: others.length && !fixed ? `Also abnormal, and not explained by ${v.answer}: ${listOf(others)}.` : null,
  };
}

export function firstLookLines(firstLook) {
  return (firstLook?.suspects || []).map((s, i) => (
    `${i + 1}. ${s.service}: ${metricWord(s.metric)} about ${level(s.metric, s.now)}, normally ${level(s.metric, s.normal)}`));
}

/** What the outage looked like beyond its root cause, for the Why tab to say first, lower-case: the first look's
    reading of the last other abnormal service it ranked (by the call graph, the one nearest the front door), and
    which other services were abnormal. Null when the run keeps nothing more: a hand-over has no blast radius, and an
    outage of the root cause alone has no other service to name. */
export function symptomLine(run) {
  const v = run.verdict || {};
  const others = (v.blast?.abnormal || []).filter((s) => s !== v.answer);
  if (!v.answer || !others.length) return null;
  const seen = (run.firstLook?.suspects || []).findLast((s) => others.includes(s.service));
  const reading = seen ? `the ${metricWord(seen.metric)} of ${seen.service} went from about ${level(seen.metric, seen.normal)} when `
    + `healthy to ${level(seen.metric, seen.now)} just after the alarm; ` : '';
  return `${reading}${listOf(others)} ${others.length === 1 ? 'was' : 'were'} abnormal as well as ${v.answer}.`;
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

const AT_ALARM = 'Just after the alarm';

/** The chart's rows, one per point: the incident's 10 minutes and, once the fix was checked on the team's own store,
    the 10 minutes read then, on the same minute marks so the two lines lie over each other. UI Kit's chart draws no
    marker of its own, so the level Claude read just after the alarm is a series of one point, at its minute mark. */
export function chartRows(reading) {
  const line = (points, when) => (points || []).map((value, i) => (
    { minute: minuteMark(i * OUTLINE_SECONDS), value: shown(reading.metric, value), when }));
  const alarm = reading?.now === undefined ? [] // a run saved before the chart marked the alarm
    : [{ minute: minuteMark(reading.nowPoint * OUTLINE_SECONDS), value: shown(reading.metric, reading.now), when: AT_ALARM }];
  return [...line(reading?.before, 'During the incident'), ...line(reading?.after, 'After the rollback'), ...alarm];
}

/** The chart in words, its text alternative, with the level Claude's explanation quotes: "Memory of recommend was
    about 380 MB when healthy and 464 MB just after the alarm, when Sherlog read it. By the end of the incident's 10
    minutes it was about 625 MB. After the rollback it read about 382 MB." Null when there is nothing to draw. */
export function readingSentence(reading, fixCheck) {
  if (!reading?.before?.length) return null;
  const { service, metric, normal, now, before, after } = reading;
  const alarm = now === undefined ? '' : ` and ${level(metric, now)} just after the alarm, when Sherlog read it`;
  let then = '';
  if (after?.length) then = ` After the rollback it read about ${level(metric, after.at(-1))}.`;
  else if (fixCheck?.method === 'replay') then = ' The demo store checks a fix by replaying the outage, which gives no readings to draw after it.';
  return `${capital(metricWord(metric))} of ${service} was about ${level(metric, normal)} when healthy${alarm}. `
    + `By the end of the incident's 10 minutes it was about ${level(metric, before.at(-1))}.${then}`;
}
