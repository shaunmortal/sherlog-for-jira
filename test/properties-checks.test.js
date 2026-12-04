// Properties of the plain-code checks around an answer (src/engine/checks.js), on generated outages whose truth is
// known from how they were built: the blast radius, the hand-over to the strong model, the fix check, why-not, and
// what a customer update may not say. Each property is checked on a hundred fresh outages every run.
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { blastRadius, graphRanking, handoffReason, hasBaseline, stillAbnormal, updateFlags, whyNot } from '../src/engine/checks.js';
import { readDoc, WINDOW_TICKS } from '../src/engine/incident.js';
import { PROPAGATING, beforeAndAfter, holds, loudFor, outage, reaches } from './arbitraries.js';

const sorted = (list) => [...list].sort();
/** The services loud for three ticks of the window on something they report: abnormal, from the faults alone. */
const abnormalIn = (o) => o.services.filter((s) => loudFor(o, s, o.measured[s]));

// --- the blast radius --------------------------------------------------------------------------------------------

holds('blast radius: the abnormal services are those loud for three ticks of the window, whichever answer is asked about', [outage], (o) => {
  for (const s of o.services) assert.deepEqual(sorted(blastRadius(o.inc, s).abnormal), sorted(abnormalIn(o)));
});

holds('blast radius: explained and unexplained split the abnormal services, losing none and inventing none', [outage], (o) => {
  for (const s of o.services) {
    const b = blastRadius(o.inc, s);
    assert.equal(b.service, s);
    assert.ok(b.explained.every((e) => b.abnormal.includes(e)), 'explained is within abnormal');
    assert.ok(b.unexplained.every((e) => !b.explained.includes(e)), 'nothing is both');
    assert.deepEqual(sorted([...b.explained, ...b.unexplained]), sorted(b.abnormal));
    assert.equal(new Set(b.abnormal).size, b.abnormal.length);
  }
});

holds('blast radius: the answer explains itself exactly when it is abnormal', [outage], (o) => {
  for (const s of o.services) {
    const b = blastRadius(o.inc, s);
    assert.equal(b.explained.includes(s), b.abnormal.includes(s));
  }
});

holds('blast radius: nothing is explained through a service that does not call the answer', [outage], (o) => {
  for (const s of o.services) {
    for (const e of blastRadius(o.inc, s).explained) assert.ok(e === s || reaches(o.calls, e, s), `${e} does not call ${s}`);
  }
});

holds('blast radius: a service whose latency and errors stayed normal, or only spiked, explains nobody else, however far its CPU or memory moved', [outage], (o) => {
  for (const s of o.services.filter((x) => !loudFor(o, x, PROPAGATING))) {
    assert.deepEqual(blastRadius(o.inc, s).explained.filter((e) => e !== s), []);
  }
});

holds('blast radius: a service slow or failing for three ticks explains itself and every abnormal caller, direct or through others', [outage], (o) => {
  for (const s of o.services.filter((x) => loudFor(o, x, PROPAGATING))) {
    const expected = abnormalIn(o).filter((a) => a === s || reaches(o.calls, a, s));
    assert.deepEqual(sorted(blastRadius(o.inc, s).explained), sorted(expected));
  }
});

holds('blast radius: `better` is null exactly when no service explains more, and otherwise the first that explains the most', [outage], (o) => {
  const count = Object.fromEntries(o.services.map((s) => [s, blastRadius(o.inc, s).explained.length]));
  const most = Math.max(...Object.values(count));
  for (const s of o.services) {
    assert.equal(blastRadius(o.inc, s).better, count[s] === most ? null : o.services.find((x) => count[x] === most));
  }
});

holds('a system with nothing loud raises no alarm, has nothing abnormal, and no answer is doubted', [outage], (o) => {
  fc.pre(!o.faults.some((f) => f.loud));
  assert.equal(o.inc.alarm, null);
  for (const s of o.services) {
    assert.deepEqual(blastRadius(o.inc, s), { service: s, abnormal: [], explained: [], unexplained: [], better: null });
    assert.equal(handoffReason(o.inc, { answer: s, escalation: null }), null);
  }
});

// --- the call-graph rule and the hand-over -----------------------------------------------------------------------

holds('the call-graph rule ranks every service exactly once, by how much of the outage each explains, never rising', [outage], (o) => {
  const ranked = graphRanking(o.inc);
  assert.deepEqual(sorted(ranked), sorted(o.services));
  const explains = ranked.map((s) => blastRadius(o.inc, s).explained.length);
  for (let i = 1; i < explains.length; i += 1) assert.ok(explains[i - 1] >= explains[i], `${ranked[i]} explains more than ${ranked[i - 1]}`);
});

holds("the cheap model's answer stands exactly when no service would explain more of the outage, and the reason names both", [outage], (o) => {
  for (const s of o.services) {
    const { better } = blastRadius(o.inc, s);
    assert.equal(handoffReason(o.inc, { answer: s, escalation: null }), better === null ? null : `${better} would explain more of the outage than ${s}`);
  }
});

holds('a verdict without an answer hands over for its own reason, whatever the telemetry shows', [outage, fc.string()], (o, why) => {
  assert.equal(handoffReason(o.inc, { answer: null, escalation: why }), why);
});

holds("the call-graph rule's first choice is never doubted by the blast check", [outage], (o) => {
  assert.equal(handoffReason(o.inc, { answer: graphRanking(o.inc)[0], escalation: null }), null);
});

// --- the fix check -----------------------------------------------------------------------------------------------

const LAST_MINUTE = Array.from({ length: 12 }, (_, i) => WINDOW_TICKS - 12 + i);
const loudAtTheEnd = (o, s, m) => LAST_MINUTE.some((t) => o.loudAt(s, m, t));

holds('the fix check: a reading is still abnormal exactly when it is loud in the last minute, or is no longer reported', [beforeAndAfter], ({ before, after }) => {
  const expected = before.services.flatMap((s) => before.measured[s].flatMap((m) => {
    if (!after.measured[s].includes(m)) return [`${s} ${m} (no data now)`]; // a fix nobody can see is not cleared
    return loudAtTheEnd(after, s, m) ? [`${s} ${m}`] : [];
  }));
  assert.deepEqual(stillAbnormal(before.inc, after.inc), expected);
});

holds('the fix check: a system back at its healthy level is cleared, whatever the incident was', [beforeAndAfter], ({ before, healthy }) => {
  assert.deepEqual(stillAbnormal(before.inc, healthy.inc), []);
});

holds("the fix check judges by the incident's healthy baseline: an outage that never stopped, so looks flat later, is still abnormal", [beforeAndAfter], ({ before }) => {
  const fault = before.faults.find((f) => f.loud);
  fc.pre(!!fault);
  const { service, metric } = fault;
  const loud = Math.max(...before.doc.series[service][metric]);
  const later = structuredClone(before.doc);
  later.series[service][metric] = later.series[service][metric].map(() => loud); // loud from its first tick to its last
  assert.ok(stillAbnormal(before.inc, readDoc(later)).includes(`${service} ${metric}`));
});

holds('an incident has a baseline to judge a fix by exactly when something is still loud in its last minute', [outage], (o) => {
  assert.equal(hasBaseline(o.inc), o.services.some((s) => o.measured[s].some((m) => loudAtTheEnd(o, s, m))));
});

// --- why not each other suspect ----------------------------------------------------------------------------------

const suspects = fc.array(fc.record({ service: fc.constantFrom('api', 'web', 'cart', 'db', 'cache', 'auth', 'ghost'), verified: fc.boolean(), verify_note: fc.constantFrom('', 'none of c1 shows it abnormal') }), { maxLength: 7 });

holds('why not: every other known suspect gets one reason, and the answer and unknown names get none', [outage, fc.nat(), suspects], (o, pick, causes) => {
  const answer = o.services[pick % o.services.length];
  const reasons = whyNot(o.inc, answer, causes);
  const others = [...new Set(causes.map((c) => c.service))].filter((s) => s !== answer && o.services.includes(s));
  assert.deepEqual(sorted(Object.keys(reasons)), sorted(others));
  for (const s of others) {
    const first = causes.find((c) => c.service === s);
    assert.ok(reasons[s].length > 0);
    assert.equal(reasons[s].startsWith('its citations failed the check'), !first.verified, reasons[s]);
    assert.ok(!/[: ]$/.test(reasons[s]), 'no trailing colon or space');
  }
});

holds('why not: with no answer, or an answer that is not one of the services, nothing is explained away', [outage, suspects, fc.constantFrom(null, undefined, '', 'ghost')], (o, causes, answer) => {
  assert.deepEqual(whyNot(o.inc, answer, causes), {});
});

holds('why not: a verified suspect with nothing loud in the window is said to be normal, and a loud one never is', [outage, fc.nat()], (o, pick) => {
  const answer = o.services[pick % o.services.length];
  const reasons = whyNot(o.inc, answer, o.services.map((service) => ({ service, verified: true })));
  for (const s of o.services.filter((x) => x !== answer)) {
    assert.equal(reasons[s] === 'nothing about it is abnormal right now', !loudFor(o, s, o.measured[s], 1), `${s}: ${reasons[s]}`);
  }
});

// --- what a customer update may not say ----------------------------------------------------------------------------

const plainWords = fc.array(fc.constantFrom('we', 'are', 'looking', 'into', 'slow', 'pages', 'for', 'some', 'shoppers', 'orders', 'may', 'fail'), { maxLength: 6 }).map((w) => w.join(' '));

holds('a customer update with a link or an email address in it is always flagged', [plainWords, fc.constantFrom('https://status.example.com', 'http://x.io', 'www.example.com', 'ops@example.com'), plainWords], (before, leak, after) => {
  const flags = updateFlags(`${before} ${leak} ${after}`, []);
  assert.deepEqual(flags, [leak.includes('@') ? 'contains an email address' : 'contains a link']);
});

holds('a code-like service name is flagged wherever it stands as a word, in any letter case, and never inside a longer word', [plainWords, fc.constantFrom('auth-svc', 'db2', 'ts-order-service', 'cart-v2'), plainWords, fc.boolean()], (before, service, after, upper) => {
  const named = upper ? service.toUpperCase() : service;
  assert.deepEqual(updateFlags(`${before} ${named}, ${after}`, [service, 'unrelated-svc']), [`mentions ${service}, also an internal service name`]);
  assert.deepEqual(updateFlags(`${before} x${named}y ${after}`, [service]), []);
});

holds('a service named with an ordinary word is flagged only where the update calls it a service', [plainWords, fc.constantFrom('cart', 'checkout', 'payment', 'search'), fc.constantFrom('service', 'API', 'database', 'servers', 'pods'), plainWords], (before, service, system, after) => {
  assert.deepEqual(updateFlags(`${before} your ${service} is ${after}`, [service]), []);
  assert.deepEqual(updateFlags(`${before} the ${service} ${system} is ${after}`, [service]), [`mentions ${service}, also an internal service name`]);
  assert.deepEqual(updateFlags(null, [service]), []);
});
