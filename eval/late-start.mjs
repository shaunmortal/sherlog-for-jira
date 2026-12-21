// Can a start stated late be told from the telemetry itself? The fix check and the verdict judge every reading against
// the incident's first 5 minutes. When the outage was already under way in them (an alert that trails it, an incident
// filed late), a reading that was bad then counts as normal, and the fix check can say the outage stopped while that
// reading is still bad: `constructed` below, where payment fails 12% of its requests from 2 minutes before the stated
// start and the team restarts its caller.
//
// The guard measured here, and not shipped: a latency or error rate whose last healthy minute sits STEP_Z above its
// first two (every reading of that minute at least half of it above) means the healthy minutes were not healthy. It
// flags the constructed case and none of the simulator's outages, but also real outages whose start is exact (RE2,
// RE3): a real system's latency drifts by that much with nothing wrong. So it would hold back fix checks that are
// right, and the panel says where the start came from instead.
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON eval/late-start.mjs
import { fixture } from './recorded.mjs';
import { readDoc } from '../src/engine/incident.js';
import { fmean } from '../src/engine/pynum.js';
import { verifyFileFix } from '../src/run.js';

const STEP_Z = 3;
const FIRST_TWO_MINUTES_GUARD = 36; // the engine's onset guard: the baseline is the first 24 of the 60 healthy ticks
const LAST_HEALTHY_MINUTE = [48, 60];
const HARM = /latency|error/i;

/** The latency and error rates of `doc` already up in the last of its healthy minutes, judged by the first two. */
export function steppedBeforeStart(doc) {
  const inc = readDoc(structuredClone(doc), FIRST_TWO_MINUTES_GUARD);
  return inc.services.flatMap((s) => inc.measured[s].filter((m) => HARM.test(m)).filter((m) => {
    const [mean, std] = inc.stats.get(`${s}|${m}`);
    const last = inc.series[s][m].slice(...LAST_HEALTHY_MINUTE);
    return (fmean(last) - mean) / std >= STEP_Z && last.every((v) => (v - mean) / std >= STEP_Z / 2);
  }).map((m) => `${s} ${m}`));
}

const TICKS = Array.from({ length: 120 }, (_, t) => t);
const jitter = (t) => 0.0004 * (t % 2);
const shop = (series) => ({ format: 'sherlog-incident/1', tick_seconds: 5, calls: { api: ['payment'], payment: [] },
  metrics: ['latency_ms', 'error_rate'], series, logs: [] });
/** payment fails from tick 36, two minutes before the stated start; api, its caller, turns slow from tick 66. */
export const constructed = {
  before: shop({
    payment: { error_rate: TICKS.map((t) => (t >= 36 ? 0.12 : 0.002) + jitter(t)), latency_ms: TICKS.map((t) => 20 + jitter(t)) },
    api: { error_rate: TICKS.map((t) => (t >= 36 ? 0.03 : 0.001) + jitter(t)), latency_ms: TICKS.map((t) => (t >= 66 ? 900 : 30) + jitter(t)) },
  }),
  // api restarted, so it is fast again; payment still fails 12% of its requests
  after: shop({
    payment: { error_rate: TICKS.map((t) => 0.12 + jitter(t)), latency_ms: TICKS.map((t) => 20 + jitter(t)) },
    api: { error_rate: TICKS.map((t) => 0.03 + jitter(t)), latency_ms: TICKS.map((t) => 30 + jitter(t)) },
  }),
};

if (import.meta.url === `file://${process.argv[1]}`) {
  const check = verifyFileFix(constructed.before, constructed.after, null, 'api');
  console.log(`constructed, payment still failing after api's restart: the fix check says ${check.cleared ? 'stopped (a false clear)' : 'not stopped'};`
    + ` the guard flags ${steppedBeforeStart(constructed.before).join(', ') || 'nothing'}`);
  for (const [name, starts] of [['sim-docs-176.json.gz', 'simulated, exact'], ['re2-docs-ob.json.gz', 'exact'], ['re2-docs-ss.json.gz', 'exact'],
    ['re2-docs-tt.json.gz', 'exact'], ['re3-docs-81.json.gz', 'exact']]) {
    const docs = Object.values(fixture(name));
    console.log(`${name} (starts ${starts}): flagged ${docs.filter((doc) => steppedBeforeStart(doc).length).length} of ${docs.length}`);
  }
}
