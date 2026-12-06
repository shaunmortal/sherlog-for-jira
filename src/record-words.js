// The incident record in words, for the panel, the review and scripts/verify-record.mjs: plain code with no import,
// so the pages bundle it for the browser too (the chain and its crypto: src/record-chain.js).

/** The check's answer in words. */
export function recordWords(result) {
  if (!result.ok) return `Record not intact: entry ${result.entry} of ${result.count} fails: ${result.why}.`;
  if (!result.count) return 'No record yet: nothing decisive has happened on this incident.';
  return `Record intact: ${result.count} ${result.count === 1 ? 'entry' : 'entries'}, signed by this site's key ${result.fingerprint}.`;
}

// --- each entry in words, for the review and the verify script ------------------------------------------------------

const FROM = { monitoring: 'monitoring', sample: 'the sample outage', upload: 'an attached file', drill: 'a drill', moriarty: 'Moriarty' };
const BY = { person: 'a person', rovo: 'Rovo' };
const PASSED = { true: ' (passed)', false: ' (failed)' };
const FIX = { cleared: 'the outage stopped', partly: "the outage's symptoms stopped, other readings still abnormal",
  'still going': 'the outage was still going' };
const utc = (at) => {
  const time = new Date(at);
  return Number.isNaN(time.getTime()) ? 'no time' : `${time.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
};
const list = (items) => (items.length ? ` (${items.join(', ')})` : '');

function verdictWords(d) {
  const said = d.nothing ? 'nothing stands out'
    : d.answer ? `root cause ${d.answer}, ${d.band}` : `handed to a person${d.firstSuspect ? `, first suspect ${d.firstSuspect}` : ''}`;
  const cites = d.cited.length ? `; cites ${d.cited.join(', ')}` : '';
  const checks = d.checks.length ? `; ${d.checks.map((c) => `${c.check}${PASSED[c.passed] ?? ''}`).join(', ')}` : '';
  return `Verdict: ${said}${cites}${checks}`;
}

const WORDS = {
  'investigation-started': (d) => `Investigation started from ${FROM[d.kind] ?? d.kind}, by ${BY[d.by] ?? d.by}`,
  verdict: verdictWords,
  'investigation-failed': (d) => `Investigation failed: ${d.error}`,
  'rollback-requested': (d) => `Rollback of ${d.service} requested: ${d.change}`
    + (d.deploy?.replicaset ? `, for ReplicaSet ${d.deploy.replicaset}${d.deploy.namespace ? ` in namespace ${d.deploy.namespace}` : ''}` : '')
    + (d.deploy?.version ? `, for version ${d.deploy.version}` : ''),
  'fix-check': (d) => `Fix check: ${FIX[d.result]}${list(d.stillAbnormal)}`, // a check that cleared has none still abnormal
  signoff: (d) => `Signed off without the fix check by ${d.by ?? 'someone'}: ${d.reason}`,
  'resolve-gate': (d) => `Resolve gate: ${d.decision === 'pass' ? 'let it be resolved' : 'kept it open'}`,
  'deploy-guard': (d) => (d.decision === 'held' ? `Deploy guard: held a deploy of ${d.service}${d.commit ? ` (commit ${d.commit})` : ''}`
    : `Deploy guard: cleared a deploy of ${d.service}, no longer held by this incident`),
};

/** One entry as one line: "#3 · 2026-12-06 09:30:05 UTC · Fix check: the outage stopped". An entry that is not one,
    or whose data is not in the shape its type says (a record changed by hand), is still a line. */
export function entryLine(entry) {
  if (!entry || typeof entry !== 'object') return 'Missing';
  let words = String(entry.type);
  try {
    words = WORDS[entry.type](entry.data);
  } catch { // a type it does not know, or data in another shape than its type's: the type alone is said
  }
  return `#${entry.seq} · ${utc(entry.at)} · ${words}`;
}
