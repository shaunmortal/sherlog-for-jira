// What the property tests (test/properties-*.test.js) share: a property as one named test, and generated outages
// whose truth is known by construction, so a property can say what the engine must find without asking the engine.
import { test } from 'node:test';
import fc from 'fast-check';
import { FORMAT, METRICS, TICK_SECONDS, WINDOW_TICKS, readDoc } from '../src/engine/incident.js';

// Each run tries new cases, a hundred per property. The mutation run fixes the seed (FAST_CHECK_SEED), so its score
// is the same every time; FAST_CHECK_RUNS asks for more cases per property, for a deeper look. Under a mutant
// (Stryker sets __STRYKER_ACTIVE_MUTANT__) a failure is enough: nobody reads its smallest counterexample.
const { FAST_CHECK_SEED: seed, FAST_CHECK_RUNS: runs, __STRYKER_ACTIVE_MUTANT__: mutant } = process.env;
fc.configureGlobal({ ...(seed ? { seed: Number(seed) } : {}), ...(runs ? { numRuns: Number(runs) } : {}), ...(mutant ? { endOnFailure: true } : {}) });

/** One property as one test: `check` holds for every case drawn from `arbs`. `quiet` names console methods the code
    under test is expected to use (a logged storage failure, say). */
export function holds(name, arbs, check, { quiet = [] } = {}) {
  test(name, async (t) => {
    for (const method of quiet) t.mock.method(console, method, () => {});
    await fc.assert(fc.asyncProperty(...arbs, async (...drawn) => check(...drawn)));
  });
}

// --- generated outages ----------------------------------------------------------------------------------------

const NAMES = ['api', 'web', 'cart', 'db', 'cache', 'auth'];
export const PROPAGATING = ['latency_ms', 'error_rate']; // what callers feel
const HEALTHY = { latency_ms: 50, error_rate: 0.02, cpu_pct: 20, memory_mb: 300 };
const LOUD = { latency_ms: 150, error_rate: 0.6, cpu_pct: 80, memory_mb: 900 }; // each at least 40 deviations up
const FAINT = { latency_ms: 51, error_rate: 0.022, cpu_pct: 20.5, memory_mb: 302 }; // each under 1 deviation up
const FIRST_FAULT_TICK = 60; // faults start after the healthy first half, so every baseline is the healthy level
const MAX_SERVICES = 6;
const MAX_FAULTS = 4;

const faultOf = (services) => fc.record({
  service: fc.nat(services - 1), metric: fc.constantFrom(...METRICS),
  from: fc.integer({ min: FIRST_FAULT_TICK, max: WINDOW_TICKS - 1 }), ticks: fc.integer({ min: 1, max: WINDOW_TICKS - FIRST_FAULT_TICK }),
  loud: fc.boolean(),
});

/** A shape: services, who calls whom (cycles allowed, as the document format allows), which metrics each reports. */
const shape = fc.integer({ min: 2, max: MAX_SERVICES }).chain((n) => fc.record({
  n: fc.constant(n),
  edges: fc.array(fc.boolean(), { minLength: n * n, maxLength: n * n }),
  reports: fc.array(fc.subarray(METRICS, { minLength: 1 }), { minLength: n, maxLength: n }),
}));

function build({ n, edges, reports }, faults) {
  const services = NAMES.slice(0, n);
  const calls = Object.fromEntries(services.map((s, i) => [s, services.filter((_, j) => i !== j && edges[i * n + j])]));
  const measured = Object.fromEntries(services.map((s, i) => [s, reports[i]]));
  const real = faults.map((f) => ({ ...f, service: services[f.service % n] })).filter((f) => measured[f.service].includes(f.metric));
  const loudAt = (s, m, t) => real.some((f) => f.loud && f.service === s && f.metric === m && t >= f.from && t < f.from + f.ticks);
  const faintAt = (s, m, t) => real.some((f) => f.service === s && f.metric === m && t >= f.from && t < f.from + f.ticks);
  const level = (s, m, t) => (loudAt(s, m, t) ? LOUD[m] : faintAt(s, m, t) ? FAINT[m] : HEALTHY[m]);
  const series = Object.fromEntries(services.map((s) => [s,
    Object.fromEntries(measured[s].map((m) => [m, Array.from({ length: WINDOW_TICKS }, (_, t) => level(s, m, t))]))]));
  const doc = { format: FORMAT, tick_seconds: TICK_SECONDS, calls, metrics: [...METRICS], series, logs: [] };
  return { doc, services, calls, measured, faults: real, loudAt, inc: readDoc(doc) };
}

/** An outage: {doc, inc (as the engine reads it), services, calls, measured, faults, loudAt(service, metric, tick)}.
    A loud fault is far past every threshold and a faint one far under, so what is abnormal is known from the faults. */
export const outage = fc.tuple(shape, fc.array(faultOf(MAX_SERVICES), { maxLength: MAX_FAULTS })).map(([s, faults]) => build(s, faults));

/** Two readings of one system, the incident and a later moment: the same services and calls, the faults each time
    their own, and the later one may have stopped reporting some metrics. */
export const beforeAndAfter = fc.tuple(shape, fc.array(faultOf(MAX_SERVICES), { maxLength: MAX_FAULTS }),
  fc.array(faultOf(MAX_SERVICES), { maxLength: MAX_FAULTS }), fc.array(fc.subarray(METRICS, { minLength: 1 }), { minLength: MAX_SERVICES, maxLength: MAX_SERVICES }))
  .map(([s, faultsBefore, faultsAfter, keeps]) => {
    const still = s.reports.map((own, i) => (own.some((m) => keeps[i].includes(m)) ? own.filter((m) => keeps[i].includes(m)) : own));
    return { before: build(s, faultsBefore), after: build({ ...s, reports: still }, faultsAfter), healthy: build(s, []) };
  });

/** The ticks of the window the agent saw: from the alarm (or 4 ticks before the end, with none) to now. */
export const windowOf = (inc) => Array.from({ length: inc.now + 1 - (inc.alarm ?? inc.now - 4) }, (_, i) => (inc.alarm ?? inc.now - 4) + i);

/** Whether `service` was loud on one of `metrics` for at least `ticks` of the window, from the faults alone. */
export function loudFor(o, service, metrics, ticks = 3) {
  const window = windowOf(o.inc);
  return metrics.some((m) => window.filter((t) => o.loudAt(service, m, t)).length >= ticks);
}

/** Whether `from` calls `to`, directly or through others, from the document's calls alone. */
export function reaches(calls, from, to) {
  const seen = new Set();
  const visit = (s) => calls[s].some((c) => c === to || (!seen.has(c) && (seen.add(c), visit(c))));
  return visit(from);
}

/** Names every object answers to (constructor, toString, __proto__ …): fast-check tries them as strings on purpose. */
export const INHERITED = new Set(Object.getOwnPropertyNames(Object.prototype));
