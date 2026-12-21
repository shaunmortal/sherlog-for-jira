// The plain-code checks around an answer, ported from the engine of record (investigate.py, fixcheck.py): does it
// explain the whole outage (blast radius), why not each other suspect, what a customer update says that it should
// not, whether the cheap model's answer stands, and after a rollback whether the outage stopped.
import { ALARM_SUSTAIN_TICKS, LOOKAHEAD_TICKS, zscoreRanking } from './incident.js';
import { fmean } from './pynum.js';
import { EVIDENCE_Z } from './tools.js';

// only slowness and failures travel up to callers; other metrics are each service's own business
const PROPAGATING = ['latency_ms', 'error_rate'];

/** The service and everything that calls it, directly or through others. */
export function upstream(service, callers) {
  const reach = new Set([service]);
  const todo = [service];
  while (todo.length) {
    for (const caller of callers[todo.pop()]) {
      if (!reach.has(caller)) {
        reach.add(caller);
        todo.push(caller);
      }
    }
  }
  return reach;
}

function windowTicks(inc) {
  const start = inc.alarm ?? inc.now - LOOKAHEAD_TICKS;
  return Array.from({ length: inc.now + 1 - start }, (_, i) => start + i);
}

/** Abnormal for most of the window the agent saw, not one spike, on the metrics the service reports. */
export function sustained(inc, service, metrics = null) {
  const ticks = windowTicks(inc);
  const ms = metrics === null ? inc.measured[service] : metrics.filter((m) => Object.hasOwn(inc.series[service], m));
  return ms.some((m) => ticks.filter((t) => inc.z(service, m, t) >= EVIDENCE_Z).length >= ALARM_SUSTAIN_TICKS);
}

/** The abnormal services this one can account for: itself, and its callers only if its own latency or errors are
    abnormal (a busy CPU or a full heap that slows nobody down cannot make callers slow). */
function explains(inc, service, abnormal) {
  const reach = sustained(inc, service, PROPAGATING) ? upstream(service, inc.callers) : new Set([service]);
  return abnormal.filter((s) => reach.has(s));
}

const abnormalNow = (inc) => zscoreRanking(inc).filter((s) => sustained(inc, s));

/** The strongest no-AI control: services by how many abnormal services each explains, ties by z-score. */
export function graphRanking(inc) {
  const ranked = zscoreRanking(inc);
  const abnormal = ranked.filter((s) => sustained(inc, s));
  const counts = Object.fromEntries(ranked.map((s) => [s, explains(inc, s, abnormal).length]));
  return [...ranked].sort((a, b) => counts[b] - counts[a]);
}

/** Does the answer explain the whole outage? Every abnormal service should be it or one of its callers. */
export function blastRadius(inc, service) {
  const abnormal = abnormalNow(inc);
  const explained = explains(inc, service, abnormal);
  let best = null;
  let most = -1;
  for (const s of inc.services) {
    const n = explains(inc, s, abnormal).length;
    if (n > most) [best, most] = [s, n];
  }
  return {
    service, abnormal, explained,
    unexplained: abnormal.filter((s) => !explained.includes(s)),
    better: most > explained.length ? best : null,
  };
}

/** Why the cheap model's verdict is not good enough to stand, or null if it is. */
export function handoffReason(inc, verdict) {
  if (!verdict.answer) return verdict.escalation;
  const { better } = blastRadius(inc, verdict.answer);
  return better ? `${better} would explain more of the outage than ${verdict.answer}` : null;
}

const abnormalMetrics = (inc, service) => inc.measured[service].filter((m) => inc.windowZ(service, m) >= EVIDENCE_Z);

/** The services between `caller` and `callee` on the shortest call chain, or null if it never reaches it. */
function pathTo(inc, caller, callee) {
  const seen = new Map([[caller, []]]);
  let frontier = [caller];
  while (frontier.length) {
    const next = [];
    for (const s of frontier) {
      for (const c of inc.callees[s]) {
        if (!seen.has(c)) {
          seen.set(c, [...seen.get(s), c]);
          next.push(c);
        }
      }
    }
    frontier = next;
  }
  return seen.has(callee) ? seen.get(callee).slice(0, -1) : null;
}

/** How the outage spread from `service` to each other service it explains: `via`, the service that one calls on its
    shortest way to it, and how many calls away it is, nearest first. For the panel's picture: the engine of record has
    no such part, and no answer depends on it. */
export function spread(inc, service, explained) {
  return explained.filter((s) => s !== service).map((s) => {
    const between = pathTo(inc, s, service);
    return { service: s, via: between[0] ?? service, hops: between.length + 1 };
  }).sort((a, b) => a.hops - b.hops);
}

const rstrip = (s, chars) => s.replace(new RegExp(`[${chars.replace(/[\]\\^-]/g, '\\$&')}]+$`), '');

/** For every suspect below the answer, the first plain-code reason it is not the cause. */
export function whyNot(inc, answer, causes) {
  if (!answer || !inc.services.includes(answer)) return {};
  const reasons = {};
  let everyone = null;
  for (const cause of causes) {
    const s = cause.service;
    if (s === answer || !inc.services.includes(s) || Object.hasOwn(reasons, s)) continue;
    const moved = abnormalMetrics(inc, s);
    const path = pathTo(inc, s, answer);
    if (!cause.verified) {
      reasons[s] = rstrip(`its citations failed the check: ${cause.verify_note ?? ''}`, ': ');
    } else if (!moved.length) {
      reasons[s] = 'nothing about it is abnormal right now';
    } else if (path !== null && moved.every((m) => PROPAGATING.includes(m))) {
      const through = path.length ? ` (through ${path.join(', ')})` : '';
      reasons[s] = `it calls ${answer}${through}, so its ${moved.join(', ')} can come from ${answer}`;
    } else if (!moved.some((m) => PROPAGATING.includes(m))) {
      reasons[s] = `only its ${moved.join(' and ')} moved, which slows no caller down`;
    } else {
      everyone = everyone ?? blastRadius(inc, answer);
      const mine = blastRadius(inc, s).explained.length;
      const theirs = everyone.explained.length;
      reasons[s] = mine > theirs
        ? `none found: it explains more of the outage than ${answer} (${mine} vs ${theirs} abnormal services), a reason to doubt the answer`
        : `it explains ${mine} of the ${everyone.abnormal.length} abnormal services; ${answer} explains ${theirs}`;
    }
  }
  return reasons;
}

// --- what a drafted customer update says that the prompt asked it not to ---------------------------------------

const WORD = '[\\p{L}\\p{N}_]';
const SYSTEM_WORDS = '(?:service|server|api|backend|database|db|cache|queue|pod|cluster|microservice)s?';
const LINK = /https?:\/\/|www\./i;
// an address is matched only from where a run of its first part's characters starts: tried from inside the run too, a
// long word with no "@" took time growing with the square of its length (20 s for 100,000 letters)
const LOCAL = `[${WORD.slice(1, -1)}.+\\-]`;
const EMAIL = new RegExp(`(?<!${LOCAL})${LOCAL}+@[${WORD.slice(1, -1)}\\-]+\\.[${WORD.slice(1, -1)}.]+`, 'u');

/** The service named as a system: a code-like name anywhere; an ordinary word only before a word like "service". */
function asSystemName(service) {
  const name = `(?<!${WORD})${service.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?!${WORD})`;
  return /[^a-z]/.test(service) ? name : `${name}[\\s\\-]+${SYSTEM_WORDS}(?!${WORD})`;
}

export function updateFlags(update, services) {
  // each pattern below takes time linear in the text: escaped names, and the email pattern anchored as above
  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
  const text = update ?? '';
  const named = services.filter((s) => new RegExp(asSystemName(s), 'iu').test(text));
  const flags = named.length ? [`mentions ${named.join(', ')}, also an internal service name`] : [];
  if (LINK.test(text)) flags.push('contains a link');
  if (EMAIL.test(text)) flags.push('contains an email address');
  return flags;
}

// --- after a rollback: has the outage stopped? (fixcheck.py) -----------------------------------------------------

export const RECENT_TICKS = 12; // the last minute of readings

/** 'service metric' for every reading whose last minute in `after` is still far above its healthy baseline in
    `before`, the incident investigated, or that `after` no longer reports (a fix nobody can see is not cleared).
    Empty: everything is back to normal. */
export function stillAbnormal(before, after) {
  const out = [];
  for (const service of before.services) {
    for (const metric of before.measured[service]) {
      if (!after.measured[service]?.includes(metric)) {
        out.push(`${service} ${metric} (no data now)`);
        continue;
      }
      const [mean, std] = before.stats.get(`${service}|${metric}`);
      if ((fmean(after.series[service][metric].slice(-RECENT_TICKS)) - mean) / std >= EVIDENCE_Z) out.push(`${service} ${metric}`);
    }
  }
  return out;
}

/** Whether the incident's own last minute is abnormal against its first minutes, the baseline a fix is judged by. */
export const hasBaseline = (inc) => stillAbnormal(inc, inc).length > 0;
