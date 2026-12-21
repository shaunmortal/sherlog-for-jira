// Properties of the small modules that decide: the resolve gate (src/gate.js), each site's share of runs
// (src/limits.js), the calibration bands the verdicts quote (src/calibration.js) and where a new incident's start
// is taken from (src/onset.js). Each property is checked on a hundred fresh cases every run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { MIN_REASON, checkResolve, cleanReason, gateDecision, needsFixCheck, signoffKey } from '../src/gate.js';
import { RUNS_PER_DAY, RUNS_PER_HOUR, countRun } from '../src/limits.js';
import { BANDS, METRICS_ONLY, SOURCE, bandOf, sureRecord, sureWords } from '../src/calibration.js';
import { LOOK_BACK_SECONDS, ONSET_GUARD_TICKS, earliestAlert, onsetLine, onsetOf } from '../src/onset.js';
import { ANSWER_CONFIDENCE, buildVerdict } from '../src/engine/tools.js';
import { holds } from './arbitraries.js';

// --- the resolve gate --------------------------------------------------------------------------------------------

const run = fc.option(fc.record({
  kind: fc.constantFrom('monitoring', 'monitoring', 'monitoring', 'upload', 'sample', 'drill', 'moriarty'),
  phase: fc.constantFrom('done', 'done', 'done', 'queued', 'investigating', 'failed'),
  requestId: fc.constantFrom('R1', 'R2'),
  verdict: fc.record({ answer: fc.constantFrom('checkout', 'db', 'cache', null), causes: fc.constant([]) }),
  fixCheck: fc.record({ cleared: fc.boolean() }),
  rollbackKey: fc.constant('INC-2'),
  feedback: fc.record({ right: fc.boolean() }),
}, { requiredKeys: ['kind', 'phase', 'requestId'] }), { nil: null });
const signoff = fc.option(fc.record({ by: fc.constant('Ada'), at: fc.nat(), reason: fc.constant('Rolled back by hand'), requestId: fc.constantFrom('R1', 'R2') }), { nil: null });
/** The four conditions, said again here from the gate's own description. */
const waits = (r) => !!r && r.kind === 'monitoring' && r.phase === 'done' && !!r.verdict?.answer && !r.fixCheck?.cleared;
const WAITING = { kind: 'monitoring', phase: 'done', requestId: 'R1', verdict: { answer: 'checkout', causes: [] } };

holds('the gate refuses only when all four hold (from monitoring, finished, answered, fix not cleared) and nobody signed off this run', [run, signoff], (r, s) => {
  assert.equal(needsFixCheck(r), waits(r));
  assert.equal(gateDecision(r, s).result, !(waits(r) && s?.requestId !== r.requestId));
});

holds('each of the four conditions is needed: undo any one and the transition goes through', [fc.constantFrom('upload', 'sample', 'drill', 'moriarty'), fc.constantFrom('queued', 'investigating', 'failed'), fc.boolean(), fc.boolean()], (kind, phase, requested, failed) => {
  const waiting = { ...WAITING, ...(requested ? { rollbackKey: 'INC-2' } : {}), ...(failed ? { fixCheck: { cleared: false } } : {}) };
  assert.equal(gateDecision(waiting, null).result, false);
  const undone = [{ ...waiting, kind }, { ...waiting, phase }, { ...waiting, verdict: { answer: null, causes: [] } }, { ...waiting, fixCheck: { cleared: true } }];
  for (const r of undone) assert.deepEqual(gateDecision(r, null), { result: true });
});

holds('a sign-off opens the gate for the run it was given on, and one given on another run changes nothing', [run, signoff], (r, s) => {
  fc.pre(r !== null && s !== null);
  if (s.requestId === r.requestId) assert.deepEqual(gateDecision(r, s), { result: true });
  else assert.deepEqual(gateDecision(r, s), gateDecision(r, null));
});

holds('a refusal names the answer, the step still to do and the way out; letting through says nothing', [run, signoff], (r, s) => {
  const decision = gateDecision(r, s);
  if (decision.result) return assert.deepEqual(decision, { result: true });
  assert.deepEqual(Object.keys(decision), ['result', 'errorMessage']);
  assert.ok(decision.errorMessage.includes(` ${r.verdict.answer}`));
  if (r.feedback?.right === false && !r.rollbackKey) { // no rollback of an answer the team says is wrong: the sign-off alone
    return assert.equal(decision.errorMessage, `Your team marked Sherlog's answer, ${r.verdict.answer}, as wrong, so there is no fix of it to check. `
      + 'In the Sherlog panel on this incident, choose Resolve without the fix check and say what fixed it.');
  }
  const step = r.fixCheck ? 'click Check again' : r.rollbackKey ? 'click Verify the fix' : 'request the rollback, then Verify the fix';
  assert.ok(decision.errorMessage.endsWith(`In the Sherlog panel on this incident, ${step}, or choose Resolve without the fix check and give a reason.`));
  return assert.equal(decision.errorMessage.startsWith("Sherlog's fix check found the outage still going"), !!r.fixCheck);
});

holds('any storage error lets the transition through: the gate never throws and never traps an incident', [run, signoff, fc.constantFrom('the run', 'the sign-off', 'both'), fc.anything()], async (r, s, broken, thrown) => {
  const readRun = async () => { if (broken !== 'the sign-off') throw thrown; return r; };
  const readSignoff = async () => { if (broken !== 'the run') throw thrown; return s; };
  assert.deepEqual(await checkResolve(readRun, readSignoff), { result: true });
}, { quiet: ['error'] });

holds('with storage readable Jira gets the decision the panel shows, and the sign-off is read only when the run waits on its fix check', [run, signoff], async (r, s) => {
  let asked = 0;
  const decision = await checkResolve(async () => r, async () => { asked += 1; return s; });
  assert.deepEqual(decision, gateDecision(r, s));
  assert.equal(asked, waits(r) ? 1 : 0);
});

const mode = fc.record({ gateFailsClosed: fc.boolean(), gateSeparateDuties: fc.boolean() });

holds('failing closed, any error reading the record keeps the work item open in the same words; otherwise it goes through', [run, signoff, mode, fc.constantFrom('the run', 'the sign-off', 'both'), fc.anything()], async (r, s, kept, broken, thrown) => {
  const readRun = async () => { if (broken !== 'the sign-off') throw thrown; return r; };
  const readSignoff = async () => { if (broken !== 'the run') throw thrown; return s; };
  const decision = await checkResolve(readRun, readSignoff, { readMode: async () => kept, readSigner: async () => 'bob', resolver: 'ada' });
  const failed = broken !== 'the sign-off' || waits(r); // the sign-off is read only when the run waits on its fix check
  if (!failed || !kept.gateFailsClosed) return assert.deepEqual(decision, { result: true });
  assert.equal(decision.result, false);
  return assert.match(decision.errorMessage, /^Sherlog could not read its record of this work item just now, and your Jira admin set its resolve gate to fail closed/);
}, { quiet: ['error'] });

const person = fc.option(fc.constantFrom('ada', 'bob'), { nil: null });

holds('under separation of duties a sign-off opens the gate only when Jira names who signed it and someone else resolves', [run, signoff, person, person], async (r, s, signer, resolver) => {
  const decision = await checkResolve(async () => r, async () => s, { readMode: async () => ({ gateSeparateDuties: true }), readSigner: async () => signer, resolver });
  if (waits(r) && s?.requestId === r.requestId) return assert.equal(decision.result, !!signer && !!resolver && signer !== resolver);
  return assert.deepEqual(decision, gateDecision(r, null)); // without a sign-off that counts, nothing changes
});

const issueKey = fc.tuple(fc.constantFrom('INC', 'OPS', 'A1'), fc.integer({ min: 1, max: 99999 })).map(([project, n]) => `${project}-${n}`);

holds('each incident has its own sign-off record, kept apart from its run', [issueKey, issueKey], (a, b) => {
  assert.equal(signoffKey(a), `signoff:${a}`);
  assert.equal(signoffKey(a) === signoffKey(b), a === b);
});

const typed = fc.oneof(fc.string({ maxLength: 60 }), fc.integer({ min: 480, max: 530 }).map((n) => 'because '.repeat(80).slice(0, n)));

holds('a kept sign-off reason is 10 to 500 characters from the start of what was typed, without the space around it', [typed, fc.constantFrom('', ' ', '\n\t ')], (text, pad) => {
  const kept = cleanReason(`${pad}${text}${pad}`);
  const said = text.trim();
  if (said.length < MIN_REASON) return assert.equal(kept, null);
  assert.ok(said.startsWith(kept));
  return assert.equal(kept.length, Math.min(said.length, 500));
});

holds('nothing but space, however much, and nothing that is not text, is a reason', [fc.oneof(fc.string({ unit: fc.constantFrom(' ', '\t', '\n'), maxLength: 600 }), fc.anything().filter((v) => typeof v !== 'string'))], (text) => {
  assert.equal(cleanReason(text), null);
});

// --- each site's share of runs -----------------------------------------------------------------------------------

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const hourOf = (ms) => Math.floor(ms / HOUR_MS);
const dayOf = (ms) => Math.floor(ms / DAY_MS);
const moment = fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2028, 0, 1) });
const stampOf = (ms) => new Date(ms).toISOString();
/** A site's record as kept at `ms`: some runs this hour, and some earlier today. */
const used = fc.record({ thisHour: fc.integer({ min: 0, max: RUNS_PER_HOUR }), earlierToday: fc.integer({ min: 0, max: RUNS_PER_DAY - RUNS_PER_HOUR }) });
const recordAt = (ms, u) => ({ hour: stampOf(ms).slice(0, 13), hourRuns: u.thisHour, day: stampOf(ms).slice(0, 10), dayRuns: u.thisHour + u.earlierToday });
// mostly seconds apart, so an hour fills; now and then hours apart, so hours and days roll over
const gaps = fc.array(fc.oneof({ weight: 12, arbitrary: fc.integer({ min: 0, max: 90_000 }) }, { weight: 1, arbitrary: fc.integer({ min: 0, max: 7 * HOUR_MS }) }), { minLength: 1, maxLength: 300 });

holds('whenever runs are asked for, a site never gets more than 20 in a UTC hour or 100 in a UTC day, and is refused only when one is used up', [moment, fc.option(used, { nil: null }), gaps], (start, before, waitsBetween) => {
  let now = start;
  let usage = before && recordAt(now, before);
  const hours = new Map([[hourOf(now), before?.thisHour ?? 0]]);
  const days = new Map([[dayOf(now), before ? before.thisHour + before.earlierToday : 0]]);
  for (const gap of waitsBetween) {
    now += gap;
    const [h, d] = [hourOf(now), dayOf(now)];
    const full = (hours.get(h) ?? 0) >= RUNS_PER_HOUR || (days.get(d) ?? 0) >= RUNS_PER_DAY;
    const counted = countRun(usage, new Date(now));
    assert.deepEqual(Object.keys(counted), [full ? 'refused' : 'usage']);
    if (full) continue; // a refused run is not counted, and the record is kept as it was
    hours.set(h, (hours.get(h) ?? 0) + 1);
    days.set(d, (days.get(d) ?? 0) + 1);
    usage = counted.usage;
    assert.deepEqual(usage, { hour: stampOf(now).slice(0, 13), hourRuns: hours.get(h), day: stampOf(now).slice(0, 10), dayRuns: days.get(d) });
    assert.ok(usage.hourRuns <= RUNS_PER_HOUR && usage.dayRuns <= RUNS_PER_DAY);
  }
});

holds('a new UTC hour starts the hour afresh, and a new UTC day starts both, whatever was used before', [moment, used, fc.integer({ min: 1, max: 60 }), fc.integer({ min: 0, max: HOUR_MS - 1 })], (then, u, hoursLater, into) => {
  const now = hourOf(then) * HOUR_MS + hoursLater * HOUR_MS + into;
  const counted = countRun(recordAt(then, u), new Date(now));
  const usedToday = u.thisHour + u.earlierToday;
  if (dayOf(now) !== dayOf(then)) assert.deepEqual(counted.usage, { hour: stampOf(now).slice(0, 13), hourRuns: 1, day: stampOf(now).slice(0, 10), dayRuns: 1 });
  else if (usedToday >= RUNS_PER_DAY) assert.match(counted.refused, /for today \(UTC\)\. Try again tomorrow\.$/);
  else assert.deepEqual([counted.usage.hourRuns, counted.usage.dayRuns], [1, usedToday + 1]);
});

holds('a refusal for the hour says when it ends, in UTC, and counting never changes the record it was given', [moment, used], (now, u) => {
  const kept = Object.freeze(recordAt(now, u));
  const counted = countRun(kept, new Date(now));
  assert.deepEqual(kept, recordAt(now, u));
  if (u.thisHour >= RUNS_PER_HOUR) assert.ok(counted.refused.endsWith(`for this hour. Try again after ${String(new Date(now).getUTCHours()).padStart(2, '0')}:59 UTC.`));
  else if (u.thisHour + u.earlierToday >= RUNS_PER_DAY) assert.match(counted.refused, /^This site has used its 100 Sherlog investigations for today/);
  else assert.deepEqual([counted.usage.hourRuns, counted.usage.dayRuns], [u.thisHour + 1, u.thisHour + u.earlierToday + 1]);
});

holds('a site with no record yet is counted as its first run', [moment, fc.constantFrom(null, undefined, {})], (now, nothing) => {
  assert.deepEqual(countRun(nothing, new Date(now)).usage, { hour: stampOf(now).slice(0, 13), hourRuns: 1, day: stampOf(now).slice(0, 10), dayRuns: 1 });
});

// --- the calibration bands ---------------------------------------------------------------------------------------

const probability = fc.oneof(fc.double({ min: 0, max: 1, noNaN: true }), fc.constantFrom(0, 0.8, 0.85, 1, 0.7999999999, 0.8499999999));

holds('every confidence from 0 to 1, and a missing one, falls in one band: the highest whose floor it reaches', [fc.oneof(probability, fc.constantFrom(undefined, null, NaN))], (confidence) => {
  const band = bandOf(confidence);
  const value = confidence || 0;
  assert.ok(BANDS.includes(band));
  assert.ok(value >= band.min);
  assert.ok(BANDS.slice(0, BANDS.indexOf(band)).every((higher) => value < higher.min));
  assert.equal(sureWords(confidence), band.words);
  assert.equal(sureRecord(confidence), `when Sherlog was this sure, it was right ${band.right} times in ${band.of} (on ${SOURCE})`);
  const m = METRICS_ONLY[BANDS.indexOf(band)];
  assert.equal(sureRecord(confidence, 'monitoring'), `when Sherlog was this sure, it was right ${m.right} times in ${m.of} (benchmark outages, read from metrics alone)`);
});

holds('a surer suspect never gets less sure words, nor a worse record, from logs or from metrics alone', [probability, probability], (a, b) => {
  const [low, high] = [Math.min(a, b), Math.max(a, b)];
  const [hi, lo] = [BANDS.indexOf(bandOf(high)), BANDS.indexOf(bandOf(low))];
  assert.ok(hi <= lo);
  for (const record of [BANDS, METRICS_ONLY]) assert.ok(record[hi].right / record[hi].of >= record[lo].right / record[lo].of);
});

holds('"unsure" is said exactly of the confidences the engine hands to a person: the words and the 80% rule agree', [probability], (confidence) => {
  const verdict = buildVerdict({ causes: [{ service: 'db', confidence, evidence: ['c0'] }] }, { c0: { shows: ['db'] } });
  assert.equal(sureWords(confidence) === 'unsure', verdict.answer === null);
  assert.equal(sureWords(confidence) === 'unsure', confidence < ANSWER_CONFIDENCE);
});

test('the bands start at 0, fall in order, and together count every one of the 252 outages their source names', () => {
  assert.equal(BANDS.at(-1).min, 0);
  for (let i = 1; i < BANDS.length; i += 1) assert.ok(BANDS[i - 1].min > BANDS[i].min);
  assert.ok(BANDS.every((b) => b.right >= 0 && b.right <= b.of));
  assert.equal(BANDS.reduce((sum, b) => sum + b.of, 0), 252);
  assert.equal(SOURCE, '252 benchmark outages');
  assert.deepEqual(BANDS.map((b) => b.words), ['very likely', 'likely', 'unsure']);
  assert.equal(METRICS_ONLY.length, BANDS.length);
  assert.ok(METRICS_ONLY.every((b) => b.right >= 0 && b.right <= b.of));
});

// --- where a new incident's start is taken from ------------------------------------------------------------------

const created = fc.integer({ min: 1_700_000_000, max: 1_900_000_000 }); // unix seconds
const iso = (seconds) => new Date(seconds * 1000).toISOString();
/** An alert as the store gives it, `offset` seconds from the incident's creation. */
const alertSpec = fc.record({
  state: fc.constantFrom('firing', 'firing', 'firing', 'pending', 'inactive'),
  labels: fc.record({ alertname: fc.oneof(fc.string({ maxLength: 12 }), fc.string({ minLength: 95, maxLength: 130 })), severity: fc.constantFrom('none', 'critical', 'warning', 'page') }, { requiredKeys: [] }),
  offset: fc.oneof(fc.integer({ min: -LOOK_BACK_SECONDS, max: 0 }), fc.integer({ min: -3 * LOOK_BACK_SECONDS, max: LOOK_BACK_SECONDS })),
});
const alertSpecs = fc.array(alertSpec, { maxLength: 8 });
const asAlert = (at) => (spec) => ({ state: spec.state, labels: spec.labels, annotations: {}, activeAt: iso(at + spec.offset), value: '1e+00' });
const counts = (spec) => spec.state === 'firing' && spec.labels.severity !== 'none' && spec.offset >= -LOOK_BACK_SECONDS && spec.offset <= 0;
const unreadable = fc.array(fc.oneof(fc.constant(null), fc.jsonValue(), fc.constantFrom({ state: 'firing', activeAt: 'not a time' }, { state: 'firing' }, { state: 'firing', activeAt: '' })), { maxLength: 4 });

holds('the start is the earliest alert firing within the two hours before the incident was created, and null when there is none', [created, alertSpecs, unreadable, unreadable], (at, specs, junkBefore, junkAfter) => {
  const found = earliestAlert([...junkBefore, ...specs.map(asAlert(at)), ...junkAfter], at);
  const counted = specs.filter(counts);
  if (!counted.length) return assert.equal(found, null);
  const first = counted.reduce((a, b) => (b.offset < a.offset ? b : a)); // of equals, the one listed first
  return assert.deepEqual(found, { name: String(first.labels.alertname || 'unnamed').slice(0, 100), at: at + first.offset });
});

holds("the start does not depend on the order the store lists its alerts in", [created, alertSpecs.chain((specs) => fc.tuple(fc.constant(specs), fc.shuffledSubarray(specs, { minLength: specs.length })))], (at, [specs, shuffled]) => {
  assert.equal(earliestAlert(shuffled.map(asAlert(at)), at)?.at, earliestAlert(specs.map(asAlert(at)), at)?.at);
});

holds('an alert counts from exactly two hours before the creation to the creation itself, and not a second outside', [created, fc.integer({ min: -3, max: 3 })], (at, seconds) => {
  const firing = (offset) => earliestAlert([asAlert(at)({ state: 'firing', labels: { alertname: 'Slow' }, offset })], at);
  assert.equal(firing(-LOOK_BACK_SECONDS - seconds) === null, seconds > 0);
  assert.equal(firing(seconds) === null, seconds > 0);
});

const storeSays = fc.oneof(fc.constant({ how: 'alerts' }), fc.constant({ how: 'an error' }), fc.jsonValue().map((answer) => ({ how: 'something else', answer })), fc.anything().map((thrown) => ({ how: 'throws', thrown })));

holds("a new incident's start is never after its creation nor over two hours before, whatever the store answers, and a store that cannot be read is said so", [created, alertSpecs, storeSays], async (at, specs, says) => {
  const alerts = specs.map(asAlert(at));
  const asked = [];
  const get = async (url) => {
    asked.push(url);
    if (says.how === 'throws') throw says.thrown;
    if (says.how === 'an error') return { status: 'error', data: { alerts } }; // only a success is an answer
    return says.how === 'alerts' ? { status: 'success', data: { alerts } } : says.answer;
  };
  const onset = await onsetOf('https://prom.example.com', at, get);
  assert.deepEqual(asked, ['https://prom.example.com/api/v1/alerts']);
  assert.ok(onset.at <= at && onset.at >= at - LOOK_BACK_SECONDS);
  const first = says.how === 'alerts' ? earliestAlert(alerts, at) : null;
  if (first) assert.deepEqual(onset, { source: 'alert', alert: first.name, at: first.at, guard: 0 });
  else assert.deepEqual(onset, { source: 'created', at, guard: ONSET_GUARD_TICKS, why: says.how === 'alerts' ? 'none' : 'unreadable' });
}, { quiet: ['log'] });

holds('the line about the start gives its clock time in UTC, names the alert it came from, and otherwise asks for the real start', [created, fc.string({ minLength: 1, maxLength: 20 }), fc.constantFrom('none', 'unreadable'), fc.integer({ min: 1, max: 4 })], (at, name, why, guardMinutes) => {
  const clock = `${iso(at).slice(11, 16)} UTC`;
  assert.equal(onsetLine({ source: 'alert', alert: name, at, guard: 0 }), `Start taken from your alert ${name}, active since ${clock}.`);
  const reason = why === 'unreadable' ? "Your store's alerts could not be read" : 'No alert was firing in your store';
  const read = `${reason}, so Sherlog read the 10 minutes before the incident was created (${clock})`;
  assert.equal(onsetLine({ source: 'created', at, guard: 0, why }), `${read}, taking the first 5 as normal. If the outage began more than 5 minutes before that, investigate again with the time it started.`);
  assert.equal(onsetLine({ source: 'created', at, guard: guardMinutes * 12, why }), `${read} and judged normal by their first ${5 - guardMinutes} minutes only, in case the outage began earlier.`);
});
