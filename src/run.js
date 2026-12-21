// One Sherlog run, start to finish, inside a Forge queue consumer (up to 900 s). Progress goes through `save` so the
// issue panel and Rovo can read it while it runs. What is kept is a small summary, never the raw telemetry.
// An investigation of the team's own telemetry (a file, their monitoring, the sample) runs here, inside Atlassian, on
// Atlassian-hosted Claude; a drill runs in Sherlog's own lab, which holds nothing of the team's.
import { SherlogError } from './sherlog.js';
import { investigateAuto, patient } from './engine/agent.js';
import { RECENT_TICKS, hasBaseline, stillAbnormal, upstream } from './engine/checks.js';
import { METRICS, readDoc, zscoreRanking } from './engine/incident.js';
import { fetchDocument } from './engine/prometheus.js';
import { fmean } from './engine/pynum.js';
import { EVIDENCE_Z } from './engine/tools.js';
import { firstLookOf, outlineAfter, readingOf, rounded } from './evidence.js';
import { findGraph, foundSummary, withGraph } from './callgraph.js';
import { beganAt, deployOf } from './deploys.js';
import { raiseBar } from './careful.js';
import { readLogsWhole } from './loki.js';
import { LAG_SECONDS, datadogDocument, deployOfDatadog, readDatadog, readDatadogSeries, settled } from './datadog.js';
import { REQUESTS, nothingStandsOut, quietLastMinute } from './nothing-stands-out.js';
import { fromCreation, onsetOf } from './onset.js';
import { EXPECTED_KEPT } from './rollback.js';
import { windowEnd } from './settings.js';

export const POLL_MS = 2000;
export const GIVE_UP_MS = 7 * 60 * 1000; // a lab's sandbox stops itself after about 4.5 minutes
export const RUN_DEADLINE_MS = 13 * 60 * 1000; // a whole run ends inside the queue consumer's 15 minutes
export const PROGRESS_MS = 10 * 1000; // while Claude works, the trail so far is saved at most this often

const MAX_CITED = 8;
const MAX_TRAIL_CALLS = 24; // 8 rounds of calls at most; 24 held every cited call in the runs looked at
const TRAIL_LINE_CHARS = 140;

/** The final investigation's read-only tool calls, as a person reads them: the call and the first line it saw.
    An auto-route hand-over starts a fresh investigation whose call ids restart, so only calls after it count; unless
    the strong model could not be reached, when the verdict is the cheap model's and so are the calls it cites. */
export function trailOf(events) {
  const handoff = events.map((e) => e.type).lastIndexOf('handoff');
  const own = events.some((e) => e.type === 'verdict' && e.unreached) ? events.slice(0, handoff) : events.slice(handoff + 1);
  return own.filter((e) => e.type === 'tool').slice(0, MAX_TRAIL_CALLS).map((e) => ({
    id: e.id,
    call: `${e.name}(${Object.values(e.args || {}).join(', ')})`,
    saw: e.error ? 'the call failed' : String((e.text || '').split('\n')[1] || '').trim().slice(0, TRAIL_LINE_CHARS),
  }));
}

const VERDICT_FIELDS = ['answer', 'escalation', 'ticket_note', 'customer_update', 'update_flags', 'why_not', 'route', 'model', 'unreached', 'tampering', 'spread'];
const DRAFTS = new Set(['ticket_note', 'customer_update', 'update_flags']);

/** The engine's note on a check, whose wording is the engine of record's, for a person: one call "shows". */
const inWords = (note) => String(note).slice(0, 200).replace(/^(c\d+) show /, '$1 shows ');

/** The parts of a Sherlog verdict a person or Rovo needs, and nothing that quotes the telemetry. */
export function summarizeVerdict(v) {
  if (!v) return null;
  // the drafts repeat the first suspect's reason: none is kept when plain code found its evidence does not show it
  const rejected = !v.answer && v.causes?.[0]?.verified === false;
  const fields = rejected ? VERDICT_FIELDS.filter((k) => !DRAFTS.has(k)) : VERDICT_FIELDS;
  const out = Object.fromEntries(fields.filter((k) => v[k] != null).map((k) => [k, v[k]]));
  out.causes = (v.causes || []).slice(0, 5).map((c) => ({
    service: c.service, fault: c.fault ?? c.fault_type ?? null, confidence: c.confidence ?? null, reason: c.reason ?? '', verified: !!c.verified,
    evidence: (c.evidence || []).slice(0, MAX_CITED).map(String), verify_note: c.verify_note ? inWords(c.verify_note) : null,
  }));
  if (v.blast) out.blast = { abnormal: v.blast.abnormal || [], explained: v.blast.explained || [] };
  return out;
}

/** Read events from `start` until one satisfies `stop`; an error event ends the run with its reason. */
async function pollUntil(read, start, stop, clock, until = Infinity) {
  const seen = [];
  const deadline = Math.min(clock.now() + GIVE_UP_MS, until);
  for (let next = start; ;) {
    const got = await read(next);
    for (const ev of got.events) {
      if (ev.type === 'error') throw new SherlogError(ev.message);
      seen.push(ev);
      if (stop(ev)) return { next: got.next, events: seen };
    }
    next = got.next;
    if (clock.now() > deadline) throw new SherlogError('Sherlog took too long, so the run was stopped.');
    await clock.sleep(POLL_MS);
  }
}

const isPhase = (phase) => (e) => e.type === 'lab' && e.phase === phase;
const handoffsOf = (events) => events.filter((e) => e.type === 'handoff').map((e) => ({ from: e.from, to: e.to, reason: e.reason }));

/**
 * A live drill on Sherlog's real eight-service system: break `service` with `fault` (or let Moriarty choose), let
 * the agent investigate, roll its answer back for real, and judge whether the outage stopped.
 */
export async function runDrill(client, { service, fault, moriarty = false, model = 'auto' }, save, clock) {
  const until = clock.now() + RUN_DEADLINE_MS;
  const started = moriarty ? await client.startMoriarty(model) : await client.startDrill(service, fault, model);
  const { lab } = started;
  let state = {
    kind: moriarty ? 'moriarty' : 'drill', phase: 'recording', taunt: started.taunt ?? null,
    service: moriarty ? null : service, fault: moriarty ? null : fault,
  };
  await save(state);
  const recorded = await pollUntil((n) => client.labEvents(lab, n), 0, isPhase('window'), clock, until);

  state = { ...state, phase: 'investigating' };
  await save(state);
  const begun = await client.investigateLab(lab);
  if (!begun?.polling) throw new SherlogError('This Sherlog server streams investigations; the Jira app needs one with shared state.');
  const agent = await pollUntil((n) => client.labAgent(lab, n), 0, (e) => e.type === 'agent_end', clock, until);
  const verdict = summarizeVerdict(agent.events.find((e) => e.type === 'verdict'));
  if (!verdict) throw new SherlogError('The investigation ended without a verdict.');
  state = { ...state, verdict, handoffs: handoffsOf(agent.events), trail: trailOf(agent.events) };
  const rolling = agent.events.find(isPhase('rolling_back'));
  if (!rolling) {
    state = { ...state, phase: 'done', rollback: null };
    await save(state);
    return state;
  }

  state = { ...state, phase: 'rolling_back', rolledBack: rolling.service };
  await save(state);
  await pollUntil((n) => client.labEvents(lab, n), recorded.next, isPhase('after_done'), clock, until);
  const judged = (await client.judgeLab(lab)).events;
  const failed = judged.find((e) => e.type === 'error');
  if (failed) throw new SherlogError(failed.message);
  const pick = (type) => judged.find((e) => e.type === type) || null;
  const rb = pick('real_rollback');
  const truth = pick('truth');
  const duel = pick('duel');
  state = {
    ...state,
    phase: 'done',
    rollback: rb && { service: rb.service, proves: !!rb.proves, stillAlarming: rb.still_alarming || [] },
    truth: truth && { root: truth.root, fault: truth.fault, decoy: truth.decoy ?? null, aiRight: !!truth.ai_top1 },
    duel: duel && { sherlogWon: !!duel.sherlog_won, score: duel.score, handedOver: !!duel.handed_over, suspectRight: !!duel.suspect_right },
  };
  await save(state);
  return state;
}

/** The agent on a team's own telemetry (a sherlog-incident/1 document attached to the issue). No rollback: Sherlog
    never touches a team's systems. */
// --- investigations inside Atlassian ---------------------------------------------------------------------------

/** Sherlog's demo store answers these queries; a team's store, the ones its admin saved. */
export const DEMO_QUERIES = Object.fromEntries(METRICS.map((m) => [m, `sherlog_demo_${m}`]));
const ABNORMAL_SHOWN = 3;

function incidentOf(doc, onsetGuard = 0, logsFrom = {}) {
  try {
    return readDoc(doc, onsetGuard, logsFrom);
  } catch (err) {
    throw new SherlogError(`The telemetry was refused: ${err.message}`);
  }
}

/** The store as the engine reads it: {url, demo, config: {queries, service_label, calls, rename}}. The demo store
    serves the simulator, so it is read as the simulator's telemetry. */
function sourceOf(store) {
  if (store.demo) return { url: store.url, queries: DEMO_QUERIES, simulated: true };
  const config = store.config || {};
  return { url: store.url, queries: config.queries || {}, service_label: config.service_label, calls: config.calls ?? null, rename: config.rename ?? {} };
}

/** The sherlog-incident/1 document a store, or Datadog, holds for the 10 minutes ending at `end`; `get` fetches one URL. */
export async function readStore(store, end, get) {
  try {
    return await (store.datadog ? readDatadog(store.datadog, end, get) : fetchDocument(sourceOf(store), end, get));
  } catch (err) {
    if (err instanceof SherlogError) throw err;
    throw new SherlogError(`Reading your monitoring failed: ${err.message}`);
  }
}

/** What Test connection says of a source: its services, and whether an alarm is firing now and where. */
function alarmOf(inc) {
  const abnormal = zscoreRanking(inc).filter((s) => inc.worst(s)[1] >= EVIDENCE_Z).slice(0, ABNORMAL_SHOWN);
  return { services: inc.services, alarm: inc.alarm !== null, abnormal };
}

/** Test a store: its services, and whether an alarm is firing now and where. */
export async function checkStore(store, now, get) {
  return alarmOf(incidentOf(await readStore(store, now, get)));
}

/** Test Datadog, as of LAG_SECONDS ago (its newest points arrive late): the services each metric's query found, in
    `found`, beside what checkStore says, or beside the `error` that stops a run reading the four. A failed query
    throws, as it does in a run. */
export async function checkDatadog(store, now, get) {
  const end = now - LAG_SECONDS;
  const { series, found } = await readDatadogSeries(store.datadog, end, get);
  try {
    return { ...alarmOf(incidentOf(datadogDocument(store.datadog, series, end))), found };
  } catch (err) {
    return { error: err.message, found };
  }
}

/** For the settings page's "Find who calls whom": the call graph the store's own service-graph metrics hold over
    the services its queries return now (src/callgraph.js), whatever `calls` the page already has. */
export async function storeGraph(store, now, get) {
  const doc = await readStore({ ...store, config: { ...store.config, calls: null } }, now, get);
  const services = Object.keys(doc.series);
  return { services, found: await findGraph(store.url, services, now, get, store.config?.rename) };
}

/** At run time, with no `calls` in settings: that graph for the services just read, or null. Best effort. */
async function foundGraph(store, doc, end, get) {
  try {
    const found = await findGraph(store.url, Object.keys(doc.series), end, get, store.config?.rename);
    return found?.calls ? found : null;
  } catch (err) {
    console.log('sherlog call graph not found, so the run goes on without one', err?.message ?? err);
    return null;
  }
}

/** With a Loki in settings, the document with the WARN and ERROR lines of its services up to the moment Claude's tools
    read to (src/loki.js), and what the run says of them: {read, lines, services}, or {read: false, why}. Best effort: a
    Loki that fails leaves the document on metrics. Nothing is read without an alarm, as nothing is investigated. */
export async function withLogs(store, doc, guard, end, get, clock) {
  const inc = store.loki ? incidentOf(doc, guard) : null;
  if (!inc || inc.alarm === null) return { doc };
  try {
    const { lines: logs, cut, from } = await readLogsWhole(store.loki, inc.services, end, inc.now, get, { clock, rename: store.config?.rename });
    // an answer that came back full: the engine holds that service's lines to the healthy minutes that were read
    const unbased = Object.keys(from).filter((s) => from[s] >= inc.baselineEnd);
    return { doc: { ...doc, logs }, said: { read: true, lines: logs.length, services: new Set(logs.map((l) => l.service)).size,
      ...(cut.length ? { cut } : {}), ...(Object.keys(from).length ? { from } : {}), ...(unbased.length ? { unbased } : {}) } };
  } catch (err) {
    console.log('sherlog logs not read, so the run goes on with the metrics alone', err?.message ?? err);
    return { doc, said: { read: false, why: String(err?.message ?? err) } };
  }
}

/** After the verdict: what changed the service it names (the answer, else the first suspect) shortly before the outage
    began, from the same store (src/deploys.js): a new ReplicaSet, an Argo CD sync, a Flux revision or a Helm release
    revision; or from Datadog, a version first seen (src/datadog.js). Null when it cannot say; never fails the run. */
function deployFor(store, verdict, began, end, get) {
  const service = verdict?.answer ?? verdict?.causes?.[0]?.service;
  if (!service) return null;
  return store.datadog ? deployOfDatadog(store.datadog, service, began, end, get) : deployOf(store.url, service, began, end, get, store.config ?? {});
}

/** Investigate a sherlog-incident/1 document inside Atlassian, cheap model first. Before each of Claude's rounds the
    trail so far is saved, at most every PROGRESS_MS and at once when a stronger model takes over, so a long run never
    looks stopped. A save that throws (a newer run took over) ends the run with that error, untouched by the engine.
    With `quiet` (the site's setting, off unless an admin turns it on), a run where nothing stands out
    (src/nothing-stands-out.js) ends there, naming no root cause, with Claude not asked; unless `anyway`, a person's
    request to investigate anyway, which such a run then keeps. A run whose last minute read shows no service's
    latency or error rate abnormal is marked `quietLastMinute` from its start: what "how sure" has meant was measured
    on outages that show there, so its verdict says it is outside that record (src/calibration.js OUTSIDE_RECORD). */
export async function runLocal(doc, chat, save, clock, kind, extra = {}, { quiet = false, anyway = false, careful = null } = {}) {
  const inc = incidentOf(doc, extra.onset?.guard, extra.logs?.from);
  if (inc.alarm === null) throw new SherlogError('No alarm fired in this telemetry, so there is nothing to investigate.');
  const nothing = quiet ? nothingStandsOut(inc) : null;
  // the no-AI first look is saved with the first progress, so the panel shows it while Claude works, and it stays
  // on the finished run beside the verdict that agreed with it or overruled it (what is kept: src/evidence.js)
  /** @type {Record<string, any>} the run as it is saved: fields are added as it goes */
  let state = { kind, phase: 'investigating', ...extra, firstLook: firstLookOf(inc), ...(quietLastMinute(inc) ? { quietLastMinute: true } : {}),
    ...(nothing && anyway ? { anyway } : {}), ...(careful ? { careful } : {}) };
  if (nothing && !anyway) {
    state = { ...state, phase: 'done', verdict: { causes: [], nothing } };
    await save(state);
    return state;
  }
  await save(state);
  const until = clock.now() + RUN_DEADLINE_MS;
  const ask = patient(chat, clock.sleep);
  let seen = [];
  let saved = { at: clock.now(), handoffs: 0 };
  let stopped = null;
  const progress = async () => {
    const handoffs = handoffsOf(seen);
    if (clock.now() - saved.at < PROGRESS_MS && handoffs.length === saved.handoffs) return;
    saved = { at: clock.now(), handoffs: handoffs.length };
    await save({ ...state, handoffs, trail: trailOf(seen) });
  };
  const timed = async (request) => {
    if (clock.now() > until) throw new SherlogError('The investigation took too long.');
    // a SherlogError, so the engine passes it on rather than turn it into a hand-over; the save's own error is rethrown
    await progress().catch((err) => {
      stopped = err;
      throw new SherlogError('The run stopped saving its progress.');
    });
    return ask(request);
  };
  // chat.models: the Claude models consumer.js chose from Forge LLMs' list (modelsFrom); the pinned ones without it
  // `careful`: an answer of Sherlog's own was judged wrong on this site, so it asks more of itself here (src/careful.js)
  const events = await investigateAuto(inc, timed, (e) => { seen = [...seen, e]; }, chat.models, careful ? raiseBar : undefined)
    .catch((err) => { throw stopped ?? err; });
  const verdict = summarizeVerdict(events.find((e) => e.type === 'verdict'));
  const reading = readingOf(inc, verdict?.answer); // the root cause's worst reading, outlined for the chart
  state = { ...state, phase: 'done', verdict, handoffs: handoffsOf(events), trail: trailOf(events), ...(reading ? { reading } : {}) };
  await save(state);
  return state;
}

/** From the team's monitoring (or Sherlog's demo store, whose truth is then known): read, then investigate. With
    `findOnset` (a new incident nobody gave a time to), `end` is when it was created, and the 10 minutes read start 5
    before the store's own earliest firing alert (ending at the creation time at the latest), else end at the creation
    time with the onset guard (src/onset.js). With no `calls` in settings, the store's own service-graph metrics are
    asked for the call graph first, and the run says it was found, not given (src/callgraph.js). After the verdict the
    store is asked whether the service it names was deployed shortly before the outage (src/deploys.js). With the
    store's `nothingStandsOut` setting on, a run where nothing stands out ends there (runLocal), unless `anyway`. With
    a Loki in settings (never the demo store's), its log lines are read too, through `getLogs` (withLogs). Datadog
    (src/datadog.js) is read once its points for the 10 minutes are in; its monitors are not read, nor a call graph
    looked for: it has the one its settings give, or none. */
export async function runStore(store, end, chat, get, truthOf, save, clock, findOnset = false, anyway = false, getLogs = get, careful = null) {
  // the demo store has no alerts
  const onset = findOnset && !store.demo ? (store.datadog ? fromCreation(end, 'datadog') : await onsetOf(store.url, end, get)) : null;
  const readEnd = onset ? windowEnd((end - onset.at) / 60, end) ?? end : end;
  if (store.datadog) await settled(readEnd, clock);
  const read = await readStore(store, readEnd, get);
  const found = store.config?.calls || store.datadog ? null : await foundGraph(store, read, readEnd, get);
  const logs = await withLogs(store.demo ? {} : store, found ? withGraph(read, found.calls) : read, onset?.guard, readEnd, getLogs, clock);
  const doc = logs.doc;
  let state = await runLocal(doc, chat, save, clock, 'monitoring', { demo: !!store.demo, end: readEnd, ...(onset ? { onset } : {}),
    ...(found ? { graph: foundSummary(found) } : {}), ...(logs.said ? { logs: logs.said } : {}) }, { quiet: store.nothingStandsOut === true, anyway, careful: store.demo ? null : careful });
  // when the outage began is kept: the panel asks Teamwork Graph, as the person, about deploys before it (src/teamwork-graph.js)
  const began = beganAt(incidentOf(doc, onset?.guard).alarm, readEnd);
  const deploy = await deployFor(store, state.verdict, began, readEnd, get);
  state = { ...state, began, ...(deploy ? { deploy } : {}) };
  if (store.demo) {
    const truth = await truthOf(end);
    state = { ...state, truth: { root: truth.root, fault: truth.fault, decoy: null, aiRight: state.verdict?.causes?.[0]?.service === truth.root } };
    await save(state);
  }
  return state;
}

/** After the team's rollback: the incident's 10 minutes and the last 10, read again; every reading's last minute
    against the incident's healthy baseline. No AI. With the run's charted `reading`, the same reading's outline now
    comes back as `after`, for the chart's second line. `service`, the one rolled back, lets a check that does not
    clear say the outage's symptoms stopped (symptomsStopped). `getNow` reads the last 10 minutes, the same store as
    `get` unless told otherwise (the demo store's replay, src/demo-store.js). */
export async function verifyStoreFix(store, end, now, get, onsetGuard = 0, reading = null, service = null, getNow = get, expected = null) {
  const before = baselineOf(await readStore(store, end, get), onsetGuard);
  // Datadog's newest points arrive late: its last 10 minutes are those that ended LAG_SECONDS ago
  const after = await readStore(store, store.datadog ? now - LAG_SECONDS : now, getNow);
  return fixFound(before, incidentOf(after), reading, 'monitoring', service, expected);
}

/** What "fixed" will look like, written before the rollback (src/fix-check.js keeps it with the rollback request and
    signs it in the record): every reading abnormal in the incident's last minute, the most abnormal first, each with
    its healthy level, its level now, and the limit it must come back under. The limit is the fix check's own
    (stillAbnormal): EVIDENCE_Z standard deviations above the healthy minutes. At most EXPECTED_KEPT are kept: the fix
    check itself still judges every reading, written down or not. */
export function expectedOf(before) {
  return stillAbnormal(before, before).map((r) => {
    const [service, metric] = [r.slice(0, r.lastIndexOf(' ')), r.slice(r.lastIndexOf(' ') + 1)];
    const [mean, std] = before.stats.get(`${service}|${metric}`);
    const now = fmean(before.series[service][metric].slice(-RECENT_TICKS));
    return { service, metric, healthy: mean, now, limit: mean + EVIDENCE_Z * std };
  }).sort((a, b) => over(b) - over(a)).slice(0, EXPECTED_KEPT)
    // the two levels are kept as every other number of the telemetry is (src/evidence.js): 3 significant digits. The
    // limit is kept exactly: it is what the fix check compares with, so a reading it finds normal has come back
    .map((r) => ({ ...r, healthy: rounded(r.healthy), now: rounded(r.now) }));
}
/** How far over its limit a reading is, in the limit's own distance from healthy: the order of its z. */
const over = ({ healthy, now, limit }) => (now - healthy) / (limit - healthy);

/** The same, from the incident's 10 minutes read again from the store, as the fix check will read them. */
export const expectedFromStore = async (store, end, get, onsetGuard = 0) => expectedOf(baselineOf(await readStore(store, end, get), onsetGuard));

/** The same, from the file an incident was investigated from. */
export const expectedFromFile = (doc) => expectedOf(baselineOf(doc, 0));

/** Each reading written down before the rollback against its last minute now: `back` when it is under the limit
    written then. A reading with no data now has not come back. */
function heldOf(expected, after) {
  return expected.map(({ service, metric, limit }) => {
    const now = after.measured[service]?.includes(metric) ? fmean(after.series[service][metric].slice(-RECENT_TICKS)) : null;
    return { service, metric, limit, now: now === null ? null : rounded(now), back: now !== null && now < limit };
  });
}

/** The same check on two sherlog-incident/1 documents instead of two reads of a store: the incident's own 10 minutes
    (the file its run investigated, read as it was: with no onset guard) and the 10 after the rollback
    (src/fix-check.js verifyAttachedFix). The file after is read first, so a malformed one is refused before the
    incident's is judged. */
export function verifyFileFix(beforeDoc, afterDoc, reading = null, service = null, expected = null) {
  const after = incidentOf(afterDoc);
  return fixFound(baselineOf(beforeDoc, 0), after, reading, 'upload', service, expected);
}

/** The incident's 10 minutes as the engine reads them, refused when their end is not abnormal against their start. */
function baselineOf(doc, onsetGuard) {
  const before = incidentOf(doc, onsetGuard);
  if (!hasBaseline(before)) {
    throw new SherlogError("The incident's 10 minutes show nothing abnormal at their end against their first 5, so there is "
      + 'no healthy baseline to judge the fix by. Investigate again with the time the incident started, then check the fix.');
  }
  return before;
}

/** Every reading's last minute after the rollback against the incident's healthy baseline; `method` names the source.
    `partly`: not cleared, but the outage's symptoms stopped (symptomsStopped), which is said and never verifies.
    `expected`, what was written down before the rollback (expectedOf), comes back scored reading by reading: said
    beside the verdict above, which it never changes. */
function fixFound(before, after, reading, method, service, expected = null) {
  const still = stillAbnormal(before, after);
  const outline = outlineAfter(after, reading);
  const partly = symptomsStopped(before, still, service);
  const next = still.length && !partly ? lookNext(before, after, still, service) : null;
  return { cleared: !still.length, ...(partly ? { partly: true } : {}), still_abnormal: still,
    method, ...(outline ? { after: outline } : {}), ...(next ? { next } : {}),
    ...(expected?.length ? { expected: heldOf(expected, after) } : {}) };
}

/** A rollback that did not stop the outage is an experiment with a result: where it says to look next, from what is
    still abnormal against the incident's healthy baseline (no AI). `back`: the rolled-back service's own readings are
    all normal again, so it was not all of the outage, and any service still abnormal may be the rest. Not `back`: the
    rollback changed nothing for it, so only a service it calls, itself slow or failing, can be what slows it. `next`
    is the one of those that explains the most of the services still abnormal (itself, and its callers when its own
    latency or error rate is abnormal: the engine's graph ranking, src/engine/checks.js), the more abnormal first
    among equals; null when there is none: then the rollback may not have taken effect, or the fault is not in what
    was rolled back. `through`: it calls `next` only through other services. Nothing is said when a reading of the
    rolled-back service has no data now, nor that nothing it calls is failing when one of those cannot be seen. Names
    hold no space (readDoc checks them). Measured on real and replayed rollbacks of the wrong service in
    eval/look-next.mjs. */
export function lookNext(before, after, still, service) {
  if (!service || !Object.hasOwn(before.measured, service)) return null;
  const read = still.map((r) => r.split(' ')).filter(([, , gone]) => !gone); // a reading with no data now says nothing
  const abnormal = [...new Set(read.map(([s]) => s))];
  const hurting = new Set(read.filter(([, m]) => REQUESTS.includes(m)).map(([s]) => s));
  const explains = (s) => (hurting.has(s) ? abnormal.filter((a) => upstream(s, before.callers).has(a)).length : 1);
  const called = (s) => s !== service && upstream(s, before.callers).has(service); // by the rolled-back service, itself or through others
  const z = (s) => Math.max(...read.filter(([name]) => name === s).map(([, m]) => {
    const [mean, std] = before.stats.get(`${s}|${m}`);
    return (fmean(after.series[s][m].slice(-RECENT_TICKS)) - mean) / std;
  }));
  const own = still.map((r) => r.split(' ')).filter(([s]) => s === service);
  if (own.some(([, , gone]) => gone)) return null; // its own readings cannot all be seen now: the rollback showed nothing
  const back = !own.length;
  const suspects = back ? abnormal : abnormal.filter((s) => hurting.has(s) && called(s));
  const [next] = [...suspects].sort((a, b) => explains(b) - explains(a) || z(b) - z(a));
  // nothing to point at: only readings with no data now are left, or a service it calls cannot be seen now
  if (!next && (back || still.some((r) => r.endsWith(')') && called(r.split(' ')[0])))) return null;
  if (!next) return { back, next: null };
  return { back, next, explains: explains(next), of: abnormal.length, ...(!back && !before.callees[service].includes(next) ? { through: true } : {}) };
}

// what may still be abnormal when the symptoms stopped: CPU and memory, by a store's names and by the app's own
const RESOURCES = ['cpu', 'memory', 'cpu_pct', 'memory_mb'];

/** Whether the outage's symptoms stopped though readings are `still` abnormal after rolling back `service`: the
    incident's own last minute had a latency or error rate abnormal; `service` is read and none of its readings is
    still abnormal; and every reading still abnormal is the CPU or memory of another service that reports its latency
    or error rate, neither abnormal in the incident's last minute: it slows nobody down (a batch job, a cache
    warm-up). So no latency or error rate is abnormal now, and a reading with no data now rules it out. The engine of
    record's rollback proves an answer once latency and errors end (testbed/outage.py rollback_decision); this asks
    more, and it never clears: the resolve gate still waits. Measured in eval/fixcheck.mjs. */
function symptomsStopped(before, still, service) {
  if (!service || !still.length || !Object.hasOwn(before.measured, service)) return false; // every service read reports a metric
  const hurt = new Set(stillAbnormal(before, before).map((r) => r.split(' ')).filter(([, m]) => REQUESTS.includes(m)).map(([s]) => s));
  return hurt.size > 0 && still.every((r) => {
    const [s, m, gone] = r.split(' ');
    return !gone && s !== service && RESOURCES.includes(m) && !hurt.has(s) && before.measured[s].some((x) => REQUESTS.includes(x));
  });
}
