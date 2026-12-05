// Properties of what a team's settings and the panel's words promise (src/settings.js, src/demo.js,
// src/frontend/verdict-words.js): the store's token and URL, what counts as an incident and as a demo, and that
// everything the engine can say reaches a person in plain words. A hundred fresh cases each, every run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { TEMPLATE, authHeader, cleanSettings, isIncident, windowEnd } from '../src/settings.js';
import { DEMO_LABEL, DEMO_SUMMARY, demoFields, demoWorkType, isDemoRun, isProjectKey, isRealIncident } from '../src/demo.js';
import { checksOf, citedBy, modelName, nextStepOf, progressLine, readOf, reasonWords, roleOf, sawOf } from '../src/frontend/verdict-words.js';
import { gateDecision, needsFixCheck } from '../src/gate.js';
import { blastRadius, whyNot } from '../src/engine/checks.js';
import { runTool } from '../src/engine/tools.js';
import { trailOf } from '../src/run.js';
import { holds, outage } from './arbitraries.js';

// --- the store's token and URL -----------------------------------------------------------------------------------

const anyText = fc.string({ unit: 'grapheme', maxLength: 30 });

holds('a user:password token goes as Basic auth that decodes back to exactly what was saved', [anyText, anyText], (user, password) => {
  const token = `${user}:${password}`;
  const header = authHeader(token);
  assert.deepEqual(Object.keys(header), ['Authorization']);
  assert.match(header.Authorization, /^Basic [A-Za-z0-9+/]+={0,2}$/);
  assert.equal(Buffer.from(header.Authorization.slice('Basic '.length), 'base64').toString(), token);
});

holds('any other token goes as a bearer token, unchanged, and no token sends no header at all', [anyText.filter((t) => t && !t.includes(':'))], (token) => {
  assert.deepEqual(authHeader(token), { Authorization: `Bearer ${token}` });
  for (const none of ['', null, undefined]) assert.deepEqual(authHeader(none), {});
});

const storeUrl = fc.oneof(
  fc.webUrl({ validSchemes: ['https', 'http'], withQueryParameters: true, withFragments: true }),
  fc.tuple(fc.constantFrom('https://', 'http://', 'HTTPS://', 'ftp://', ''), fc.constantFrom('', 'user@', 'user:pw@', ':pw@'), fc.domain(),
    fc.constantFrom('', '/', '//', '/api/prom', '/a b', '/x@y', '?q=@', '\\@evil.example')).map((parts) => parts.join('')),
  fc.string(),
);

holds('a store URL that is kept is https with no user name, password or space in it, and is kept the same when saved again', [storeUrl, fc.constantFrom('', ' ', ' \n')], (url, pad) => {
  let kept;
  try {
    kept = cleanSettings({ url: `${pad}${url}${pad}`, config: TEMPLATE });
  } catch (err) {
    return assert.match(err.message, /^(Give the URL of your Prometheus-compatible store|The store URL must start with https:\/\/)/);
  }
  assert.match(kept.url, /^https:\/\/\S+$/);
  assert.ok(kept.url.length <= 500 && !kept.url.endsWith('/'));
  if (URL.canParse(kept.url)) assert.deepEqual([new URL(kept.url).protocol, new URL(kept.url).username, new URL(kept.url).password], ['https:', '', '']);
  return assert.equal(cleanSettings(kept).url, kept.url);
});

holds('for an incident that started over 5 minutes ago, the 10 minutes read end 5 minutes after it started, never in the future; otherwise they end now', [fc.double({ min: 0, max: 1500, noNaN: true }), fc.integer({ min: 1_700_000_000, max: 1_900_000_000 })], (minutesAgo, now) => {
  const end = windowEnd(minutesAgo, now);
  if (minutesAgo <= 5) return assert.equal(end, undefined);
  assert.ok(Math.abs(end - (now - minutesAgo * 60 + 300)) < 1e-3);
  return assert.ok(end < now);
});

// --- what counts as an incident, and as a demo -------------------------------------------------------------------

const otherLabels = fc.array(fc.constantFrom('outage', 'p1', 'incidents', 'not-incident', 'customer'), { maxLength: 4 });
const plainType = fc.constantFrom('Task', 'Bug', 'Story', 'Change', 'Epic', 'Service request', undefined);
const anyCase = (word) => fc.mixedCase(fc.constant(word));
const fieldsOf = (type, labels) => ({ issuetype: type && { name: type }, labels });

holds('a work item labelled incident, in any letter case, is an incident whatever its type', [plainType, otherLabels, anyCase('incident'), fc.nat()], (type, labels, label, at) => {
  const place = at % (labels.length + 1);
  assert.equal(isIncident(fieldsOf(type, [...labels.slice(0, place), label, ...labels.slice(place)])), true);
});

holds('a work type with incident in its name, in any letter case, is an incident whatever its labels', [fc.constantFrom('', 'Major ', '[System] '), anyCase('incident'), fc.constantFrom('', ' report', 's'), fc.option(otherLabels, { nil: undefined })], (before, word, after, labels) => {
  assert.equal(isIncident(fieldsOf(`${before}${word}${after}`, labels)), true);
});

holds('anything else is not an incident: a label must be the word itself, not merely contain it', [plainType, fc.option(otherLabels, { nil: undefined })], (type, labels) => {
  assert.equal(isIncident(fieldsOf(type, labels)), false);
});

holds('a practice incident Sherlog filed is never a real incident; without its label, real means incident', [fc.constantFrom('Incident', 'Task', 'Bug', undefined), fc.subarray(['incident', DEMO_LABEL, 'p1', 'Incident'])], (type, labels) => {
  const fields = fieldsOf(type, labels);
  assert.equal(isRealIncident(fields), labels.includes(DEMO_LABEL) ? false : isIncident(fields));
});

holds("a run is a demo exactly when it runs on Sherlog's own systems or was told, with true itself, to read the demo store", [fc.constantFrom('sample', 'drill', 'moriarty', 'upload', 'monitoring'), fc.constantFrom(true, false, undefined, 'true', 1)], (kind, demoStore) => {
  assert.equal(isDemoRun({ kind, demoStore }), ['sample', 'drill', 'moriarty'].includes(kind) || demoStore === true);
});

const workType = fc.record({
  id: fc.integer({ min: 10000, max: 10050 }).map(String), subtask: fc.boolean(),
  name: fc.constantFrom('Incident', 'Major incident', '[System] Incident', 'Task', 'Bug', 'Story', 'Change', 'Emergency change', 'Sub-task', 'Epic'),
});

holds("the practice incident is filed as one of the project's own work types, never a sub-task, and always counts as an incident but never a real one", [fc.array(workType, { maxLength: 8 }), fc.boolean()], (types, skipIncident) => {
  const pick = demoWorkType(types, { skipIncident });
  const usable = types.filter((t) => !t.subtask);
  const incidents = usable.filter((t) => /incident/i.test(t.name));
  const plain = usable.filter((t) => !/incident/i.test(t.name) && !/\bchange\b/i.test(t.name));
  if (!pick) return assert.ok(!plain.length && (skipIncident || !incidents.length), 'a usable type was passed over');
  assert.ok(types.includes(pick.type) && !pick.type.subtask);
  assert.equal(/incident/i.test(pick.type.name), !skipIncident && incidents.length > 0);
  const fields = { issuetype: { name: pick.type.name }, labels: pick.labels };
  assert.ok(isIncident(fields) && !isRealIncident(fields));
  const filed = demoFields('OPS', pick);
  return assert.deepEqual([filed.project, filed.issuetype, filed.labels, filed.summary], [{ key: 'OPS' }, { id: pick.type.id }, pick.labels, DEMO_SUMMARY]);
});

holds('a project key that is accepted is safe in a path or a query as it stands: capitals, digits and underscores, two or more', [fc.oneof(fc.string(), fc.stringMatching(/^[A-Z][A-Z0-9_]{1,9}$/), fc.constantFrom('ops', 'O', 'OPS-1', 'OPS/../X', 'OPS ', 'OPS\n', undefined, null, 42))], (key) => {
  if (!isProjectKey(key)) return;
  assert.equal(encodeURIComponent(key), key);
  assert.ok(key.length >= 2 && key === key.toUpperCase() && !/^[0-9_]/.test(key));
});

// --- the panel's words -------------------------------------------------------------------------------------------

const ids = fc.array(fc.constantFrom('c0', 'c1', 'c2', 'c3'), { maxLength: 4 });
const suspect = fc.record({ service: fc.constantFrom('cart', 'checkout', 'db'), verified: fc.boolean(), evidence: ids });
const blast = fc.subarray(['cart', 'checkout', 'frontend', 'db', 'cache']).chain((abnormal) => fc.record({ abnormal: fc.constant(abnormal), explained: fc.subarray(abnormal) }));
/** A stored run as the panel gets it. A fix is checked only after its rollback was requested. */
const storedRun = fc.record({
  kind: fc.constantFrom('monitoring', 'monitoring', 'upload', 'sample', 'drill', 'moriarty'), phase: fc.constantFrom('done', 'done', 'done', 'investigating', 'failed'),
  requestId: fc.constant('R1'),
  verdict: fc.record({ answer: fc.constantFrom('cart', 'cart', null), causes: fc.array(suspect, { maxLength: 3 }), blast }, { requiredKeys: ['answer', 'causes'] }),
  rollbackKey: fc.constant('INC-2'), fixCheck: fc.record({ cleared: fc.boolean() }), rollback: fc.record({ proves: fc.boolean() }),
  handoffs: fc.constant([{ from: 'claude-haiku-5-5', to: 'claude-opus-5-5' }]), pirUrl: fc.constant('https://wiki.example/p'),
  feedback: fc.record({ right: fc.boolean() }),
}, { requiredKeys: ['kind', 'phase', 'requestId'] }).map(({ fixCheck, ...r }) => (r.rollbackKey && fixCheck ? { ...r, fixCheck } : r));

holds('every check the panel shows is a short label marked passed, failed or neither; "explains all" passes only when nothing abnormal is left over', [storedRun], (r) => {
  const checks = checksOf(r);
  for (const c of checks) assert.ok(c.label.length > 0 && c.label.length <= 40 && [true, false, null].includes(c.ok), JSON.stringify(c));
  const [n, k] = [r.verdict?.blast?.abnormal.length ?? 0, r.verdict?.blast?.explained.length ?? 0];
  const explains = checks.filter((c) => c.label.startsWith('Explains'));
  assert.equal(explains.length, n ? 1 : 0);
  const all = { 1: 'the only abnormal service', 2: 'both abnormal services' }[n] ?? `all ${n} abnormal services`;
  const part = k ? `${k} of the ${n} abnormal services` : 'no abnormal service';
  if (n) assert.deepEqual(explains[0], k >= n ? { label: `Explains ${all}`, ok: true } : { label: `Explains ${part}`, ok: null });
  const failed = [r.verdict?.causes[0]?.verified === false, r.rollback?.proves === false, r.fixCheck?.cleared === false].filter(Boolean).length;
  assert.equal(checks.filter((c) => c.ok === false).length, failed);
});

holds('the loop only moves forward: no rollback or fix check is asked of a lab or sample run, of a verdict the team marked wrong, or once the fix has cleared', [storedRun], (r) => {
  const step = nextStepOf(r);
  assert.ok(['rollback', 'verify', 'review', 'done'].includes(step));
  if (['drill', 'moriarty', 'sample'].includes(r.kind) || r.fixCheck?.cleared) assert.ok(step === 'review' || step === 'done', step);
  if (step === 'rollback') assert.ok(r.phase === 'done' && r.verdict?.answer && !r.rollbackKey && r.feedback?.right !== false);
  if (step === 'verify') assert.ok(r.kind === 'monitoring' && r.rollbackKey);
  if (step === 'review' || step === 'done') assert.equal(step === 'done', !!r.pirUrl);
});

holds('whenever the resolve gate refuses, the step its message names is the step the panel offers, and the sign-off is always named', [storedRun], (r) => {
  fc.pre(needsFixCheck(r));
  const said = gateDecision(r, null).errorMessage;
  const step = nextStepOf(r);
  const markedWrong = r.feedback?.right === false && !r.rollbackKey; // the panel then offers no rollback of that answer
  assert.equal(step, r.rollbackKey ? 'verify' : markedWrong ? (r.pirUrl ? 'done' : 'review') : 'rollback');
  assert.equal(said.includes('request the rollback'), step === 'rollback');
  assert.equal(/click (Verify the fix|Check again)/.test(said), step === 'verify');
  assert.equal(said.startsWith(`Your team marked Sherlog's answer, ${r.verdict.answer}, as wrong`), markedWrong);
  assert.ok(said.includes('choose Resolve without the fix check'));
});

const toolEvent = (c) => ({ type: 'tool', id: c.id, name: c.name, args: c.args, text: c.text, error: c.error });

holds('every call the engine can make, and what it showed, reaches the panel in plain words, with none of the engine’s notation', [outage], (o) => {
  const made = [runTool(o.inc, 'top_anomalies', {}, 'c0'), ...o.services.flatMap((s) => [
    ...o.measured[s].map((m) => runTool(o.inc, 'get_metric', { service: s, metric: m }, 'c1')),
    runTool(o.inc, 'get_logs', { service: s }, 'c2'), runTool(o.inc, 'get_dependencies', { service: s }, 'c3')])];
  for (const call of made) {
    const [step] = trailOf([toolEvent(call)]);
    const read = readOf(step.call);
    assert.notEqual(read, step.call);
    assert.doesNotMatch(read, /[_()]/, read);
    if (call.args.service) assert.ok(read.includes(call.args.service), read);
    const saw = sawOf(step.saw);
    assert.notEqual(saw, step.saw, `not recognised: ${step.saw}`);
    assert.doesNotMatch(saw, /z=|±|_ms|_pct|_mb|_rate|WARN\/ERROR/, saw);
  }
});

holds('each cited call lists every suspect citing it, once per citation, with whether code accepted that suspect', [fc.array(suspect, { maxLength: 5 })], (causes) => {
  const by = citedBy(causes);
  const cited = causes.flatMap((c) => c.evidence.map((id) => ({ id, service: c.service, verified: c.verified })));
  assert.deepEqual([...by.keys()].sort(), [...new Set(cited.map((c) => c.id))].sort());
  assert.equal([...by.values()].flat().length, cited.length);
  for (const c of cited) assert.ok(by.get(c.id).some((x) => x.service === c.service && x.verified === c.verified));
});

holds('every reason the engine gives for ruling a suspect out reads as a sentence with its metrics in words', [outage, fc.nat()], (o, pick) => {
  const answer = o.services[pick % o.services.length];
  for (const reason of Object.values(whyNot(o.inc, answer, o.services.map((service) => ({ service, verified: true }))))) {
    const words = reasonWords(reason);
    assert.doesNotMatch(words, /latency_ms|error_rate|cpu_pct|memory_mb/);
    assert.match(words, /^[A-Z]/);
    assert.equal(reasonWords(words), words);
  }
});

holds('every service ruled out has one place in the outage: affected by the answer, abnormal and unexplained, or normal, as the blast radius has it', [outage, fc.nat()], (o, pick) => {
  const answer = o.services[pick % o.services.length];
  const found = blastRadius(o.inc, answer);
  for (const s of o.services) {
    const role = roleOf({ answer, blast: found }, s);
    const expected = found.unexplained.includes(s) ? [`Abnormal, not explained by ${answer}`, 'removed'] : found.abnormal.includes(s) ? [`Affected by ${answer}`, 'moved'] : ['Looked normal', 'default'];
    assert.deepEqual([role.label, role.appearance], expected);
  }
});

holds('a model id reads as Claude and its family, and a missing or unknown one still reads as a Claude model', [fc.constantFrom('haiku', 'sonnet', 'opus', 'fable'), fc.constantFrom('-5-5', '-4', ''), fc.oneof(fc.string(), fc.constantFrom(undefined, null, '', 'claude', 42))], (family, version, other) => {
  assert.equal(modelName(`claude-${family}${version}`), `Claude ${family[0].toUpperCase()}${family.slice(1)}`);
  assert.ok(modelName(other).startsWith('Claude ') && modelName(other).length > 'Claude '.length);
});

holds('the progress line counts the calls so far, one "call" and several "calls", and is shown only while investigating', [fc.constantFrom('investigating', 'investigating', 'queued', 'done'), fc.array(fc.constant({ id: 'c' }), { maxLength: 30 }), fc.boolean()], (phase, trail, handedOver) => {
  const line = progressLine({ phase, trail, handoffs: handedOver ? [{ from: 'claude-haiku-5-5', to: 'claude-opus-5-5' }] : [] });
  if (phase !== 'investigating' || !trail.length) return assert.equal(line, null);
  return assert.equal(line, `${trail.length} read-only call${trail.length === 1 ? '' : 's'} so far${handedOver ? ' · Claude Opus is re-checking' : ''}`);
});

// --- found by these properties, since fixed ------------------------------------------------------------------------

test('when the team marked the verdict wrong, the gate sends them to the sign-off, not to a rollback the panel no longer offers', () => {
  const run = { kind: 'monitoring', phase: 'done', requestId: 'R1', verdict: { answer: 'checkout', causes: [] }, feedback: { right: false } };
  assert.equal(nextStepOf(run), 'review');
  assert.deepEqual(gateDecision(run, null), { result: false, errorMessage: "Your team marked Sherlog's answer, checkout, as wrong, so there is no "
    + 'fix of it to check. In the Sherlog panel on this incident, choose Resolve without the fix check and say what fixed it.' });
  assert.deepEqual(gateDecision(run, { requestId: 'R1' }), { result: true });
});
