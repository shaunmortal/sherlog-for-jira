// Properties of the verifier and the verdict (src/engine/tools.js): a suspect stands only when a call it cites was
// made and showed it abnormal, and a verdict answers only with a verified first suspect at least 80% sure. Checked
// on generated calls and submissions, and on real tool calls over generated outages whose truth is known.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { METRICS } from '../src/engine/incident.js';
import { ANSWER_CONFIDENCE, MAX_SUSPECTS, buildVerdict, runTool, verifyCause } from '../src/engine/tools.js';
import { INHERITED, holds, loudFor, outage } from './arbitraries.js';

const SUSPECTS = ['api', 'web', 'cart', 'db'];
const MADE = ['c0', 'c1', 'c2', 'c3', 'c4'];
const NEVER_MADE = ['c9', 'c17', 'x', 'call-3'];
const isDict = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Some of the calls c0 to c4, each showing some of the suspects abnormal. */
const calls = fc.subarray(MADE).chain((ids) => fc.tuple(...ids.map(() => fc.subarray(SUSPECTS)))
  .map((shows) => Object.fromEntries(ids.map((id, i) => [id, { id, shows: shows[i] }]))));
const service = fc.constantFrom(...SUSPECTS);

// a model writes a call id bare, or as the tool results print it
const WRITTEN = { bare: (id) => id, bracketed: (id) => `[${id}]`, spaced: (id) => `  ${id} `, both: (id) => `[ ${id} ]` };
const citation = fc.record({ id: fc.constantFrom(...MADE, ...NEVER_MADE), how: fc.constantFrom(...Object.keys(WRITTEN)) });
const written = (c) => WRITTEN[c.how](c.id);
const citations = fc.array(citation, { minLength: 1, maxLength: 6 });
const supports = (made, c, suspect) => !!made[c.id]?.shows.includes(suspect);

// --- the verifier ------------------------------------------------------------------------------------------------

holds('the verifier accepts a suspect exactly when a call it cites was made and showed that suspect abnormal', [calls, service, citations], (made, suspect, cited) => {
  const [accepted] = verifyCause({ service: suspect, evidence: cited.map(written) }, made);
  assert.equal(accepted, cited.some((c) => supports(made, c, suspect)));
});

holds('a suspect that cites nothing is never accepted, whatever the calls showed', [calls, service, fc.constantFrom(undefined, null, [], '', 0, 7, true, {})], (made, suspect, evidence) => {
  assert.deepEqual(verifyCause({ service: suspect, evidence }, made), [false, 'no evidence cited']);
});

holds("the verifier's note names every supporting call and no other, and a refusal says whether the calls were ever made", [calls, service, citations], (made, suspect, cited) => {
  const [, note] = verifyCause({ service: suspect, evidence: cited.map(written) }, made);
  const supporting = cited.filter((c) => supports(made, c, suspect)).map((c) => c.id);
  const missing = cited.filter((c) => !MADE.includes(c.id) || !(c.id in made)).map((c) => c.id);
  if (supporting.length) assert.equal(note, `${supporting.join(', ')} show ${suspect} abnormal`);
  else if (missing.length === cited.length) assert.equal(note, `cited call(s) ${missing.join(', ')} were never made`);
  else assert.equal(note, `none of ${cited.map((c) => c.id).join(', ')} shows ${suspect} abnormal`);
});

holds('citing more calls, or making more calls, never turns an accepted suspect into a refused one', [calls, calls, service, citations, fc.array(citation, { maxLength: 4 })], (made, more, suspect, cited, extra) => {
  const [before] = verifyCause({ service: suspect, evidence: cited.map(written) }, made);
  const [after] = verifyCause({ service: suspect, evidence: [...cited, ...extra].map(written) }, { ...more, ...made });
  assert.ok(!before || after);
});

holds('a call that showed only other services never vouches for a suspect, however many times it is cited', [service, fc.subarray(SUSPECTS), fc.integer({ min: 1, max: 5 })], (suspect, shown, times) => {
  const made = { c1: { id: 'c1', shows: shown.filter((s) => s !== suspect) } };
  assert.equal(verifyCause({ service: suspect, evidence: Array(times).fill('c1') }, made)[0], false);
});

// --- real tool calls as evidence ---------------------------------------------------------------------------------

holds('a get_dependencies call vouches only for the service it was asked about, however unhealthy its neighbours look', [outage], (o) => {
  for (const asked of o.services) {
    const call = runTool(o.inc, 'get_dependencies', { service: asked }, 'c1');
    assert.deepEqual(call.shows, loudFor(o, asked, o.measured[asked], 1) ? [asked] : []);
    for (const other of o.services.filter((s) => s !== asked)) {
      assert.equal(verifyCause({ service: other, evidence: ['c1'] }, { c1: call })[0], false, `${other} through a call about ${asked}`);
    }
  }
});

holds('a get_metric call is evidence for its own service alone, and only when that reading is abnormal over the window', [outage], (o) => {
  for (const s of o.services) {
    for (const m of METRICS) {
      const call = runTool(o.inc, 'get_metric', { service: s, metric: m }, 'c1');
      assert.equal(call.error, false);
      assert.deepEqual(call.shows, o.measured[s].includes(m) && loudFor(o, s, [m], 1) ? [s] : []);
    }
  }
});

holds('the first call, top_anomalies, is evidence for exactly the services with a reading abnormal over the window', [outage], (o) => {
  const call = runTool(o.inc, 'top_anomalies', {}, 'c0');
  assert.deepEqual([...call.shows].sort(), o.services.filter((s) => loudFor(o, s, o.measured[s], 1)).sort());
});

holds('a quiet service is never the answer: citing the first call verifies a suspect exactly when that call showed it', [outage], (o) => {
  const c0 = runTool(o.inc, 'top_anomalies', {}, 'c0');
  for (const s of o.services) {
    const verdict = buildVerdict({ causes: [{ service: s, confidence: 0.9, evidence: ['[c0]'] }] }, { c0 });
    assert.equal(verdict.answer, loudFor(o, s, o.measured[s], 1) ? s : null);
  }
});

const toolName = fc.oneof(fc.constantFrom('get_metric', 'get_logs', 'get_dependencies', 'top_anomalies'), fc.string());
const toolArgs = fc.oneof(fc.jsonValue(), fc.record({ service: fc.constantFrom('api', 'web', 'cart', 'ghost'), metric: fc.constantFrom(...METRICS, 'nope') }, { requiredKeys: [] }));

holds('a call to an unknown tool, service or metric, or with arguments that are not an object, is an error result that shows nothing', [outage, toolName, toolArgs], (o, name, args) => {
  fc.pre(!INHERITED.has(name)); // see the todo test below
  const call = runTool(o.inc, name, args, 'c7');
  const known = ['get_metric', 'get_logs', 'get_dependencies', 'top_anomalies'].includes(name);
  const valid = known && isDict(args) && (name === 'top_anomalies'
    || (o.services.includes(args.service) && (name !== 'get_metric' || METRICS.includes(args.metric))));
  assert.equal(call.error, !valid);
  assert.ok(call.text.startsWith(valid ? `[c7] ${name}(` : '[c7] error: '));
  assert.ok(call.shows.every((s) => o.services.includes(s)));
  if (call.error) assert.deepEqual(call.shows, []);
});

// --- the verdict -------------------------------------------------------------------------------------------------

const stated = fc.oneof(fc.double({ min: 0, max: 1, noNaN: true }),
  fc.constantFrom(0.8, 0.7999999, 0.85, 1, 0, 1.5, -0.2, '0.9', ' .5 ', '1e-1', true, false, null, 'high', '', [0.9], {}));
const suspect = fc.record({
  service, fault_type: fc.constantFrom('latency', 'errors', 'cpu', 'memory', 'unknown'), reason: fc.string(), confidence: stated,
  evidence: fc.array(citation, { maxLength: 4 }),
});
const notASuspect = fc.constantFrom(null, 'api', 3, []);
const submission = fc.record({
  causes: fc.array(fc.oneof({ weight: 6, arbitrary: suspect }, { weight: 1, arbitrary: notASuspect }), { maxLength: 9 }),
  ticket_note: fc.string(), customer_update: fc.string(),
});
/** The submission as a model sends it: call ids written its own way. */
const sent = (sub, write = written) => ({ ...sub, causes: sub.causes.map((c) => (isDict(c) ? { ...c, evidence: c.evidence.map(write) } : c)) });

holds('a verdict answers exactly when its first suspect is verified and at least 80% sure, and the answer is that suspect', [calls, submission], (made, sub) => {
  const verdict = buildVerdict(sent(sub), made);
  const [top] = verdict.causes;
  const stands = !!top && top.verified && top.confidence >= ANSWER_CONFIDENCE;
  assert.equal(verdict.answer, stands ? top.service : null);
  assert.equal(verdict.escalation === null, stands);
});

holds('a hand-over says which rule refused the answer: nothing submitted, the citation check, or the confidence rule', [calls, submission], (made, sub) => {
  const { causes: [top], escalation } = buildVerdict(sent(sub), made);
  if (!top) assert.equal(escalation, 'no suspects submitted');
  else if (!top.verified) assert.equal(escalation, `top suspect failed verification (${top.verify_note})`);
  else if (top.confidence < ANSWER_CONFIDENCE) assert.match(escalation, /^confidence \d{1,2}% is below 80%$/);
  else assert.equal(escalation, null);
});

holds('every suspect is verified from its own citations, and they stay in the order submitted, five at most', [calls, submission], (made, sub) => {
  const verdict = buildVerdict(sent(sub), made);
  const kept = sub.causes.slice(0, MAX_SUSPECTS).filter(isDict);
  assert.deepEqual(verdict.causes.map((c) => c.service), kept.map((c) => c.service));
  assert.deepEqual(verdict.causes.map((c) => c.evidence), kept.map((c) => c.evidence.map((e) => e.id)));
  assert.deepEqual(verdict.causes.map((c) => c.verified), kept.map((c) => c.evidence.some((e) => supports(made, e, c.service))));
  assert.equal(verdict.calls, Object.keys(made).length);
  assert.equal(verdict.ticket_note, sub.ticket_note);
  assert.equal(verdict.customer_update, sub.customer_update);
});

holds('the answer depends on the first suspect alone: what is ranked below it never changes it', [calls, suspect, submission], (made, first, sub) => {
  const alone = buildVerdict(sent({ ...sub, causes: [first] }), made);
  const ranked = buildVerdict(sent({ ...sub, causes: [first, ...sub.causes] }), made);
  assert.equal(ranked.answer, alone.answer);
  assert.equal(ranked.escalation, alone.escalation);
});

holds('a call id cited in brackets or with spaces counts as the same call', [calls, submission], (made, sub) => {
  assert.deepEqual(buildVerdict(sent(sub), made), buildVerdict(sent(sub, (c) => c.id), made));
});

holds('a stated confidence is kept when it is a probability, and anything else is brought into 0 to 1', [fc.oneof(fc.jsonValue(), fc.double({ noNaN: true }), stated)], (value) => {
  const [{ confidence }] = buildVerdict({ causes: [{ service: 'api', confidence: value, evidence: [] }] }, {}).causes;
  assert.ok(confidence >= 0 && confidence <= 1, `${confidence}`);
  if (typeof value === 'number') assert.ok(confidence === Math.min(1, Math.max(0, value)));
  if (value === null || typeof value === 'object') assert.equal(confidence, 0);
});

holds('a confidence under 80% never answers, however good the citations, and from 80% up a verified first suspect always does', [fc.double({ min: 0, max: 1, noNaN: true }), service], (confidence, suspectName) => {
  const made = { c0: { id: 'c0', shows: [suspectName] } };
  const verdict = buildVerdict({ causes: [{ service: suspectName, confidence, evidence: ['c0'] }] }, made);
  assert.equal(verdict.answer, confidence >= 0.8 ? suspectName : null);
});

holds('building a verdict changes neither the submission nor the calls', [calls, submission], (made, sub) => {
  const raw = sent(sub);
  const [rawBefore, madeBefore] = [structuredClone(raw), structuredClone(made)];
  buildVerdict(raw, made);
  assert.deepEqual(raw, rawBefore);
  assert.deepEqual(made, madeBefore);
});

holds('a submission that is not a list of suspects is a hand-over with no suspects, never a throw', [calls, fc.jsonValue()], (made, causes) => {
  fc.pre(!Array.isArray(causes) || !causes.some(isDict));
  const verdict = buildVerdict({ causes }, made);
  assert.deepEqual([verdict.causes, verdict.answer, verdict.escalation], [[], null, 'no suspects submitted']);
});

// --- found by these properties, not fixed here (tests and tooling only) ------------------------------------------

test('a cited call id that every object answers to (constructor, toString, __proto__) is a call that was never made',
  { todo: 'src/engine/tools.js verifyCause looks a cited id up with `in`, which also finds inherited names, then reads .shows of a function and throws; Object.hasOwn(calls, id) would refuse it as never made, as the engine of record does' }, () => {
    for (const id of INHERITED) assert.deepEqual(verifyCause({ service: 'api', evidence: [id] }, {}), [false, `cited call(s) ${id} were never made`]);
  });

test('a tool named after something every object has (toString, constructor) is an unknown tool',
  { todo: 'src/engine/tools.js problemWith checks the name with `in HANDLERS`, which finds inherited names: runTool then throws or returns a result that is not one. Not reachable through the agent today, which only runs the tools it offered' }, () => {
    const o = fc.sample(outage, { numRuns: 1, seed: 1 })[0];
    for (const name of INHERITED) {
      const call = runTool(o.inc, name, { service: o.services[0] }, 'c1');
      assert.deepEqual([call.error, call.shows], [true, []]);
    }
  });
