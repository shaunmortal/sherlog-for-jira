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

/** The change a rollback request undoes, as the store saw it: a ReplicaSet (entries without a kind are one, as before
    other kinds existed), an Argo CD sync, a Flux revision, a Helm release revision or a version first seen in Datadog (src/deploys.js). */
function changeWords(deploy) {
  if (!deploy) return '';
  const where = deploy.namespace ? ` in namespace ${deploy.namespace}` : '';
  switch (deploy.kind ?? 'replicaset') {
    case 'argocd': return deploy.app ? `, for the Argo CD sync of Application ${deploy.app}${where}` : ', for an Argo CD sync';
    case 'flux': return `, for Flux ${deploy.object} ${deploy.name} at revision ${deploy.revision}${where}`;
    case 'helm': return `, for revision ${deploy.revision} of Helm release ${deploy.release}${where}`;
    case 'datadog': return deploy.version ? `, for version ${deploy.version}` : ', for a new version';
    default: return deploy.replicaset ? `, for ReplicaSet ${deploy.replicaset}${where}` : '';
  }
}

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
  // `expects`: the readings written down then that must come back under their limits (src/run.js expectedOf)
  // `after`: the rollback before it, which did not stop the outage; `wrongFirst`: a demo incident's wrong one, on purpose
  'rollback-requested': (d) => `Rollback of ${d.service} requested: ${d.change}${changeWords(d.deploy)}`
    + `${d.after ? `, after the rollback of ${d.after.service} (${d.after.change}) did not stop the outage` : ''}`
    + `${d.wrongFirst ? ' (demo: a wrong service, rolled back first on purpose)' : ''}`
    + `${d.expects?.length ? `; what fixed will look like written down: ${d.expects.length} reading${d.expects.length === 1 ? '' : 's'} to come back` : ''}`,
  // a check that cleared has none still abnormal; `held`: how many of the readings written down came back
  'fix-check': (d) => `Fix check: ${FIX[d.result]}${list(d.stillAbnormal)}${d.held ? `; ${d.held.back} of ${d.held.of} written down came back` : ''}`,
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
