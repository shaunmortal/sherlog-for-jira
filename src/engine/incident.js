// An outage as Sherlog investigates it, ported from the engine of record (sim.py's Incident, byo.py's document
// checks): 10 minutes of telemetry in 120 ticks of 5 s, each reading's healthy baseline from the first 5 minutes,
// the alarm, and the call graph. The checks refuse what the server's checks refuse.
import { fmean, pstdev } from './pynum.js';
import { MARK, blameable, plain, reason } from './shield.js';

export const FORMAT = 'sherlog-incident/1';
export const TICK_SECONDS = 5;
export const WINDOW_TICKS = 120;
export const BASELINE_TICKS = 60;
export const LOOKAHEAD_TICKS = 4;
export const ALARM_Z = 4.0;
export const ALARM_SUSTAIN_TICKS = 3;
export const METRICS = ['latency_ms', 'error_rate', 'cpu_pct', 'memory_mb'];
export const FAULTS = ['latency', 'errors', 'cpu', 'memory'];
const STD_FLOOR = { latency_ms: 2.0, error_rate: 0.01, cpu_pct: 1.5, memory_mb: 6.0 };
const GENERIC_FLOOR_SHARE = 0.01;
const GENERIC_FLOOR_MIN = 1e-6;
const LIMITS = { latency_ms: [0.1, null], error_rate: [0.0, 1.0], cpu_pct: [0.0, 100.0], memory_mb: [1.0, null] };

// the shop's call graph, for documents that bring none: caller -> the services it calls
export const CALLS = {
  frontend: ['catalog', 'recommend', 'cart', 'checkout'], recommend: ['catalog'],
  checkout: ['cart', 'payment', 'shipping', 'currency', 'email'], shipping: ['currency'], catalog: ['db'],
  cart: ['cache'], payment: [], email: [], currency: [], db: [], cache: [],
};
export const SERVICES = Object.keys(CALLS);
const RPC = {
  frontend: 'Render', recommend: 'ListRecommendations', checkout: 'PlaceOrder', shipping: 'GetQuote',
  catalog: 'ListProducts', cart: 'GetCart', payment: 'Charge', email: 'SendConfirmation', currency: 'Convert',
  db: 'Query', cache: 'Get',
};

const callersOf = (calls) => Object.fromEntries(Object.keys(calls).map((s) => [s, Object.keys(calls).filter((c) => calls[c].includes(s))]));
const SHOP_CALLERS = callersOf(CALLS);

function stdFloor(metric, mean) {
  return Object.hasOwn(STD_FLOOR, metric) ? STD_FLOOR[metric] : Math.max(GENERIC_FLOOR_SHARE * Math.abs(mean), GENERIC_FLOOR_MIN);
}

export class Incident {
  /** `calls` null is the shop's graph; `metrics` the document's own metric names, else the shop's four.
      `onsetGuard` (sim.py's ONSET_GUARD): the last ticks before the stated start kept out of the healthy baseline,
      for a start known to be late; the alarm is still sought from the stated start. */
  constructor({ series, logs = [], calls = null, metrics = METRICS, onsetGuard = 0, logsFrom = {} }) {
    this.root = null; // the truth of an upload is unknown
    this.series = series;
    this.logs = logs;
    this.logsFrom = logsFrom; // service -> the first tick its log lines are whole from, where a store's answer was cut
    this.calls = calls;
    this.metrics = metrics;
    this.selfMeasured = false;
    this.services = calls ? Object.keys(calls) : SERVICES;
    this.callees = calls ?? CALLS;
    this.callers = calls ? callersOf(calls) : SHOP_CALLERS;
    this.measured = Object.fromEntries(this.services.map((s) => [s, metrics.filter((m) => Object.hasOwn(series[s], m))]));
    this.baselineEnd = BASELINE_TICKS - onsetGuard;
    this.stats = new Map();
    for (const s of this.services) {
      for (const m of this.measured[s]) {
        const base = series[s][m].slice(0, this.baselineEnd);
        const mean = fmean(base);
        this.stats.set(`${s}|${m}`, [mean, Math.max(pstdev(base), stdFloor(m, mean))]);
      }
    }
    this.windowZs = new Map();
    this.alarm = this.alarmOn(metrics);
    this.now = this.alarm === null ? WINDOW_TICKS - 1 : Math.min(this.alarm + LOOKAHEAD_TICKS, WINDOW_TICKS - 1);
  }

  z(service, metric, tick) {
    const [mean, std] = this.stats.get(`${service}|${metric}`);
    return (this.series[service][metric][tick] - mean) / std;
  }

  /** The first tick where any watched metric stayed ALARM_Z above normal for ALARM_SUSTAIN_TICKS ticks. */
  alarmOn(metrics) {
    const watched = this.services.flatMap((s) => metrics.filter((m) => Object.hasOwn(this.series[s], m)).map((m) => [s, m]));
    for (let t = BASELINE_TICKS; t < WINDOW_TICKS; t += 1) {
      const fired = watched.some(([s, m]) => {
        for (let k = t - ALARM_SUSTAIN_TICKS + 1; k <= t; k += 1) if (!(this.z(s, m, k) >= ALARM_Z)) return false;
        return true;
      });
      if (fired) return t;
    }
    return null;
  }

  /** The mean z-score from the alarm to now. */
  windowZ(service, metric) {
    const key = `${service}|${metric}`;
    if (!this.windowZs.has(key)) {
      const start = this.alarm ?? this.now - LOOKAHEAD_TICKS;
      const zs = [];
      for (let t = start; t <= this.now; t += 1) zs.push(this.z(service, metric, t));
      this.windowZs.set(key, fmean(zs));
    }
    return this.windowZs.get(key);
  }

  /** The service's most abnormal metric and its window z-score (the first of equals). */
  worst(service) {
    let best = null;
    for (const m of this.measured[service]) {
      const z = this.windowZ(service, m);
      if (best === null || z > best[1]) best = [m, z];
    }
    return best;
  }
}

/** The no-AI ranking: services by their strongest deviation (a stable sort, as Python's). */
export function zscoreRanking(inc) {
  return [...inc.services].sort((a, b) => inc.worst(b)[1] - inc.worst(a)[1]);
}

// --- reading a document ---------------------------------------------------------------------------------------

const LEVELS = ['INFO', 'WARN', 'ERROR'];
const MAX_LOG_LINES = 2000;
export const MAX_LOG_CHARS = 500;
const MIN_SERVICES = 2;
export const MAX_SERVICES = 80;
const MAX_METRICS = 10;
const MAX_NAME_CHARS = 40;
export const SERVICE_NAME = new RegExp(`^[a-z](?:[a-z0-9-]{0,${MAX_NAME_CHARS - 2}}[a-z0-9])?$`);
const RPC_NAME = new RegExp(`^[A-Za-z][A-Za-z0-9_]{0,${MAX_NAME_CHARS - 1}}$`);
const METRIC_NAME = new RegExp(`^[a-z][a-z0-9_]{0,${MAX_NAME_CHARS - 1}}$`);
const DOC_KEYS = ['format', 'tick_seconds', 'calls', 'rpc', 'metrics', 'series', 'logs'];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const shown = (name) => (String(name).length <= MAX_NAME_CHARS ? JSON.stringify(name) : `${JSON.stringify(String(name).slice(0, MAX_NAME_CHARS))}…`);
const fail = (message) => { throw new Error(message); };
const fmt = (v) => String(v);

function checkNames(names, pattern, what) {
  for (const n of names) {
    if (typeof n !== 'string' || !pattern.test(n)) fail(`${shown(n)} is not a valid ${what} name`);
  }
}

export function checkCalls(calls) {
  if (!isObject(calls)) fail('calls must map each service to the list of services it calls');
  const services = Object.keys(calls);
  if (services.length < MIN_SERVICES || services.length > MAX_SERVICES) fail(`calls must name ${MIN_SERVICES} to ${MAX_SERVICES} services`);
  checkNames(services, SERVICE_NAME, 'service');
  for (const [s, callees] of Object.entries(calls)) {
    if (!Array.isArray(callees)) fail(`calls.${s} must be a list of services`);
    checkNames(callees, SERVICE_NAME, 'service');
    if (callees.includes(s)) fail(`${s} calls itself`);
    const unknown = callees.find((c) => !Object.hasOwn(calls, c));
    if (unknown) fail(`${s} calls ${unknown}, which is not one of the services in calls; add it, with the services it calls (or [])`);
    const twice = callees.find((c, i) => callees.indexOf(c) !== i);
    if (twice) fail(`${s} lists ${twice} twice`);
  }
}

function checkTicks(values, metric, where) {
  if (!Array.isArray(values) || values.length !== WINDOW_TICKS) fail(`${where} must hold exactly ${WINDOW_TICKS} readings`);
  const bad = values.findIndex((v) => typeof v !== 'number' || !Number.isFinite(v));
  if (bad >= 0) fail(`${where} tick ${bad} is not a finite number`);
  if (!Object.hasOwn(LIMITS, metric)) return;
  const [lo, hi] = LIMITS[metric];
  const out = values.findIndex((v) => v < lo || (hi !== null && v > hi));
  if (out >= 0) fail(`${where} tick ${out} is ${fmt(values[out])}, but ${metric} must be ${hi === null ? `at least ${lo}` : `between ${lo} and ${hi}`}`);
}

/** The service a log line implicates: the first other service it names, by name or RPC, as a whole word, and one
    the writer may blame (shield.js's blameable; any, when null); else the service that wrote it. A caller's complaint
    about an RPC points at the callee. */
export function about(writer, text, names, allowed = null) {
  const words = Object.keys(names).sort((a, b) => b.length - a.length); // the longest first, stable
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'));
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])(${escaped.join('|')})(?![\\p{L}\\p{N}_])`, 'gu');
  for (const match of text.matchAll(pattern)) {
    const s = names[match[1]];
    if (s !== writer && (allowed === null || allowed.has(s))) return s;
  }
  return writer;
}

/** A checked sherlog-incident/1 document as an Incident. Throws with a reason a person can act on. */
/** A line as the investigation sees it: on one line, never the fence (shield.js's plain). One written to steer the
    investigation keeps its place and level, but its text is replaced and it implicates only its writer. */
function logLine(e, names, allowed) {
  const text = plain(e.text);
  if (reason(text)) return { tick: e.tick, service: e.service, level: e.level, text: MARK, about: e.service };
  return { tick: e.tick, service: e.service, level: e.level, text, about: about(e.service, text, names, allowed[e.service]) };
}

export function readDoc(doc, onsetGuard = 0, logsFrom = {}) {
  if (!isObject(doc)) fail('the telemetry must be a JSON object');
  const extra = Object.keys(doc).find((k) => !DOC_KEYS.includes(k));
  if (extra) fail(`unexpected field ${shown(extra)}`);
  if (doc.format !== FORMAT) fail(`format must be "${FORMAT}"`);
  if (doc.tick_seconds !== TICK_SECONDS) fail(`tick_seconds must be ${TICK_SECONDS}`);
  const calls = doc.calls ?? null;
  if (calls !== null) checkCalls(calls);
  const services = calls ? Object.keys(calls) : SERVICES;
  const rpc = doc.rpc ?? null;
  if (rpc !== null) {
    if (!calls) fail("rpc needs calls: without them the services are the shop's, whose RPC names are fixed");
    if (!isObject(rpc)) fail('rpc must map services to their RPC names');
    const owners = {};
    for (const [s, name] of Object.entries(rpc)) {
      if (!Object.hasOwn(calls, s)) fail(`${s} is not one of the services in calls`);
      checkNames([name], RPC_NAME, 'RPC');
      if (Object.hasOwn(calls, name) || Object.hasOwn(owners, name)) fail(`${name} names both ${owners[name] ?? name} and ${s}; give each its own name`);
      owners[name] = s;
    }
  }
  const metrics = doc.metrics ?? null;
  if (metrics !== null) {
    if (!Array.isArray(metrics) || metrics.length < 1 || metrics.length > MAX_METRICS) fail(`metrics must list 1 to ${MAX_METRICS} names`);
    checkNames(metrics, METRIC_NAME, 'metric');
    const twice = metrics.find((m, i) => metrics.indexOf(m) !== i);
    if (twice) fail(`${twice} is listed twice`);
  }
  if (!isObject(doc.series)) fail('series must map each service to its readings');
  const missing = services.find((s) => !Object.hasOwn(doc.series, s));
  if (missing) fail(`series has no readings for ${missing}`);
  const stranger = Object.keys(doc.series).find((s) => !services.includes(s));
  if (stranger) fail(calls ? `${shown(stranger)} is not one of the services in calls` : `${shown(stranger)} is not one of the shop's services; send your own call graph in calls`);
  for (const s of services) {
    const own = doc.series[s];
    if (!isObject(own)) fail(`series.${s} must map metrics to readings`);
    const allowed = metrics ?? METRICS;
    const unknown = Object.keys(own).find((m) => !allowed.includes(m));
    if (unknown) fail(`series.${s} has ${shown(unknown)}, which is not one of ${allowed.join(', ')}`);
    if (metrics === null) {
      const lacking = METRICS.find((m) => !Object.hasOwn(own, m));
      if (lacking) fail(`series.${s} has no ${lacking}`);
    } else if (!Object.keys(own).length) {
      fail(`series.${s} reports none of the metrics in metrics; give it at least one`);
    }
    for (const [m, values] of Object.entries(own)) checkTicks(values, m, `series.${s}.${m}`);
  }
  const logs = doc.logs === undefined ? [] : doc.logs; // may be left out, but not null
  if (!Array.isArray(logs) || logs.length > MAX_LOG_LINES) fail(`logs must be a list of at most ${MAX_LOG_LINES} lines`);
  logs.forEach((e, i) => {
    if (!isObject(e) || Object.keys(e).some((k) => !['tick', 'service', 'level', 'text'].includes(k))) fail(`logs.${i} must have tick, service, level and text only`);
    if (!Number.isInteger(e.tick) || e.tick < 0 || e.tick >= WINDOW_TICKS) fail(`logs.${i}.tick must be 0 to ${WINDOW_TICKS - 1}`);
    if (typeof e.service !== 'string' || !services.includes(e.service)) fail(`logs.${i}.service ${shown(e.service)} is not one of the services`);
    if (!LEVELS.includes(e.level)) fail(`logs.${i}.level must be INFO, WARN or ERROR`);
    if (typeof e.text !== 'string' || !e.text.length || e.text.length > MAX_LOG_CHARS) fail(`logs.${i}.text must be 1 to ${MAX_LOG_CHARS} characters`);
  });
  const names = calls ? { ...Object.fromEntries(services.map((s) => [s, s])), ...Object.fromEntries(Object.entries(rpc ?? {}).map(([s, n]) => [n, s])) }
    : { ...Object.fromEntries(SERVICES.map((s) => [s, s])), ...Object.fromEntries(Object.entries(RPC).map(([s, n]) => [n, s])) };
  const allowed = blameable(calls ?? CALLS);
  const sorted = logs.map((e, i) => [e, i]).sort((a, b) => a[0].tick - b[0].tick || a[1] - b[1]).map(([e]) => e);
  return new Incident({
    series: Object.fromEntries(services.map((s) => [s, doc.series[s]])),
    logs: sorted.map((e) => logLine(e, names, allowed)),
    calls,
    metrics: metrics ?? METRICS,
    onsetGuard,
    logsFrom,
  });
}
