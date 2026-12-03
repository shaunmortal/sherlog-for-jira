// One Sherlog run, start to finish, inside a Forge queue consumer (up to 900 s). Progress goes through `save` so the
// issue panel and Rovo can read it while it runs. What is kept is a small summary, never the raw telemetry.
import { SherlogError } from './sherlog.js';

export const POLL_MS = 2000;
export const GIVE_UP_MS = 7 * 60 * 1000; // a lab's sandbox stops itself after about 4.5 minutes
export const RUN_DEADLINE_MS = 13 * 60 * 1000; // a whole run ends inside the queue consumer's 15 minutes

const MAX_CITED = 8;
const MAX_TRAIL_CALLS = 24; // 8 rounds of calls at most; 24 held every cited call in the runs looked at
const TRAIL_LINE_CHARS = 140;

/** The final investigation's read-only tool calls, as a person reads them: the call and the first line it saw.
    An auto-route hand-over starts a fresh investigation whose call ids restart, so only calls after it count. */
export function trailOf(events) {
  const start = events.map((e) => e.type).lastIndexOf('handoff') + 1;
  return events.slice(start).filter((e) => e.type === 'tool').slice(0, MAX_TRAIL_CALLS).map((e) => ({
    id: e.id,
    call: `${e.name}(${Object.values(e.args || {}).join(', ')})`,
    saw: e.error ? 'the call failed' : String((e.text || '').split('\n')[1] || '').trim().slice(0, TRAIL_LINE_CHARS),
  }));
}

const VERDICT_FIELDS = ['answer', 'escalation', 'ticket_note', 'customer_update', 'update_flags', 'why_not', 'route', 'model'];

/** The parts of a Sherlog verdict a person or Rovo needs, and nothing that quotes the telemetry. */
export function summarizeVerdict(v) {
  if (!v) return null;
  const out = Object.fromEntries(VERDICT_FIELDS.filter((k) => v[k] != null).map((k) => [k, v[k]]));
  out.causes = (v.causes || []).slice(0, 5).map((c) => ({
    service: c.service, fault: c.fault ?? null, confidence: c.confidence ?? null, reason: c.reason ?? '', verified: !!c.verified,
    evidence: (c.evidence || []).slice(0, MAX_CITED).map(String), verify_note: c.verify_note ? String(c.verify_note).slice(0, 200) : null,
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
export async function runUpload(client, incident, model, save, clock, kind = 'upload') {
  const { job } = await client.startJob(incident, model);
  let state = { kind, phase: 'investigating' };
  await save(state);
  const got = await pollUntil((n) => client.jobEvents(job, n), 0, (e) => e.type === 'agent_end', clock);
  const verdict = summarizeVerdict(got.events.find((e) => e.type === 'verdict'));
  if (!verdict) throw new SherlogError('The investigation ended without a verdict.');
  state = { ...state, phase: 'done', verdict, handoffs: handoffsOf(got.events), trail: trailOf(got.events) };
  await save(state);
  return state;
}

/**
 * An investigation of the 10 minutes before `end` straight from the team's monitoring store. Sherlog reads the
 * store itself; for Sherlog's demo store, what it really broke is read afterwards and shown with the verdict.
 */
export async function runSource(client, source, end, model, save, clock) {
  const started = await client.startSourceJob(source, end, model);
  let state = { kind: 'monitoring', phase: 'investigating', demo: !!started.demo, end: started.end ?? end };
  await save(state);
  const got = await pollUntil((n) => client.jobEvents(started.job, n), 0, (e) => e.type === 'agent_end', clock);
  const verdict = summarizeVerdict(got.events.find((e) => e.type === 'verdict'));
  if (!verdict) throw new SherlogError('The investigation ended without a verdict.');
  state = { ...state, phase: 'done', verdict, handoffs: handoffsOf(got.events), trail: trailOf(got.events) };
  if (started.demo) {
    const truth = await client.demoTruth(started.end);
    state = { ...state, truth: { root: truth.root, fault: truth.fault, decoy: null, aiRight: verdict.causes?.[0]?.service === truth.root } };
  }
  await save(state);
  return state;
}
