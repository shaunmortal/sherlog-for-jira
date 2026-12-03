import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RUN_DEADLINE_MS, runDrill, runSource, runUpload, summarizeVerdict, trailOf } from '../src/run.js';

const clock = () => { let t = 0; return { now: () => t, sleep: async (ms) => { t += ms; } }; };
const VERDICT = { type: 'verdict', answer: 'payments', escalation: null, ticket_note: 'note', customer_update: 'upd',
  update_flags: [], why_not: { orders: 'it calls payments' }, blast: { abnormal: ['payments', 'orders'], explained: ['payments', 'orders'], extra: 1 },
  causes: [{ service: 'payments', confidence: 0.9, reason: 'slow', verified: true, citations: ['c1'] }], telemetry: 'never kept' };

/** A lab that records, then investigates, then (if `answer`) rolls back and is judged; events come in pages. */
function scriptedLab({ answer = 'payments', duel = null, error = null } = {}) {
  const lab = [{ type: 'lab', phase: 'up' }, { type: 'lab_tick', k: 0, sample: {} }, { type: 'lab', phase: 'window' }];
  const agent = [{ type: 'lab', phase: 'recorded', alarm: 93 }, { type: 'handoff', from: 'haiku', to: 'opus', reason: 'unsure' },
    { ...VERDICT, answer }, ...(answer ? [{ type: 'lab', phase: 'rolling_back', service: answer }] : []), { type: 'agent_end' }];
  if (error) agent.splice(1, 0, { type: 'error', message: error });
  const page = (list, start) => ({ events: list.slice(start, start + 2), next: Math.min(list.length, start + 2) });
  const calls = [];
  return {
    calls,
    startDrill: async (...a) => { calls.push(['drill', ...a]); return { lab: 'L' }; },
    startMoriarty: async () => { calls.push(['moriarty']); return { lab: 'L', taunt: 'Catch me.' }; },
    labEvents: async (_, start) => page(lab, start),
    investigateLab: async () => { lab.push({ type: 'lab_after', k: 0, sample: {} }, { type: 'lab', phase: 'after_done', service: answer }); return { polling: true }; },
    labAgent: async (_, start) => page(agent, start),
    judgeLab: async () => ({ events: [
      { type: 'real_rollback', service: answer, proves: true, still_alarming: [] },
      { type: 'truth', root: 'payments', fault: 'latency', decoy: duel ? 'catalog' : null, ai_top1: true },
      ...(duel ? [duel] : [])] }),
  };
}

test('a drill runs to the real rollback and keeps only a summary', async () => {
  const saved = [];
  const final = await runDrill(scriptedLab(), { service: 'payments', fault: 'latency' }, async (s) => saved.push(s), clock());
  assert.deepEqual(saved.map((s) => s.phase), ['recording', 'investigating', 'rolling_back', 'done']);
  assert.equal(final.verdict.answer, 'payments');
  assert.deepEqual(final.rollback, { service: 'payments', proves: true, stillAlarming: [] });
  assert.equal(final.truth.aiRight, true);
  assert.deepEqual(final.handoffs, [{ from: 'haiku', to: 'opus', reason: 'unsure' }]);
  assert.ok(!JSON.stringify(final).includes('never kept'));
});

test("Moriarty's duel and taunt are kept", async () => {
  const duel = { type: 'duel', sherlog_won: false, score: { sherlog: 0, moriarty: 3 }, handed_over: true, suspect_right: true };
  const final = await runDrill(scriptedLab({ duel }), { moriarty: true }, async () => {}, clock());
  assert.equal(final.taunt, 'Catch me.');
  assert.deepEqual(final.duel, { sherlogWon: false, score: { sherlog: 0, moriarty: 3 }, handedOver: true, suspectRight: true });
});

test('with no suspect nothing is rolled back, and an error event ends the run with its reason', async () => {
  const final = await runDrill(scriptedLab({ answer: null }), { service: 'payments', fault: 'latency' }, async () => {}, clock());
  assert.equal(final.phase, 'done');
  assert.equal(final.rollback, null);
  await assert.rejects(runDrill(scriptedLab({ error: 'Opus failed' }), { moriarty: true }, async () => {}, clock()), /Opus failed/);
});

test('an upload is investigated through a polled job', async () => {
  const events = [{ type: 'telemetry' }, VERDICT, { type: 'agent_end' }];
  const client = { startJob: async () => ({ job: 'J' }), jobEvents: async (_, s) => ({ events: events.slice(s), next: events.length }) };
  const final = await runUpload(client, { services: [] }, 'auto', async () => {}, clock());
  assert.equal(final.kind, 'upload');
  assert.deepEqual(final.verdict.blast, { abnormal: ['payments', 'orders'], explained: ['payments', 'orders'] });
  assert.equal(summarizeVerdict(null), null);
});

test('the sample outage runs like an upload but keeps its own kind', async () => {
  const events = [VERDICT, { type: 'agent_end' }];
  const client = { startJob: async () => ({ job: 'J' }), jobEvents: async (_, s) => ({ events: events.slice(s), next: events.length }) };
  const saved = [];
  const final = await runUpload(client, { services: [] }, 'auto', async (st) => saved.push(st.kind), clock(), 'sample');
  assert.equal(final.kind, 'sample');
  assert.deepEqual([...new Set(saved)], ['sample']);
});

test("a run from the team's monitoring reads the store, and the demo store's truth is shown after", async () => {
  const events = [VERDICT, { type: 'agent_end' }];
  const asked = [];
  const client = {
    startSourceJob: async (source, end) => { asked.push({ source, end }); return { job: 'J', demo: true, end: 1700 }; },
    jobEvents: async (_, s) => ({ events: events.slice(s), next: events.length }),
    demoTruth: async (at) => ({ root: 'payments', fault: 'latency', at }),
  };
  const source = { url: 'https://sherlog-jade.vercel.app/demo/prometheus' };
  const final = await runSource(client, source, 1700, 'auto', async () => {}, clock());
  assert.deepEqual(asked, [{ source, end: 1700 }]);
  assert.equal(final.kind, 'monitoring');
  assert.equal(final.demo, true);
  assert.deepEqual(final.truth, { root: 'payments', fault: 'latency', decoy: null, aiRight: true });
  assert.equal(final.end, 1700); // the moment investigated, for checking the fix later
});

test("a team's own store has no truth to show: the team says whether it was right", async () => {
  const events = [VERDICT, { type: 'agent_end' }];
  const client = {
    startSourceJob: async () => ({ job: 'J', demo: false, end: 1 }),
    jobEvents: async (_, s) => ({ events: events.slice(s), next: events.length }),
    demoTruth: async () => { throw new Error('never asked for a team store'); },
  };
  const final = await runSource(client, { url: 'https://prom.example.com' }, 1, 'auto', async () => {}, clock());
  assert.equal(final.demo, false);
  assert.equal(final.truth, undefined);
});

test("the evidence trail is the final investigation's calls, one line each, and the verdict keeps its citations", () => {
  const tool = (id, name, args, text) => ({ type: 'tool', id, name, args, text, error: false });
  const events = [
    tool('c0', 'top_anomalies', {}, '[c0] top_anomalies()\nhaiku saw this'),
    { type: 'handoff', from: 'haiku', to: 'opus', reason: 'unsure' },
    tool('c0', 'top_anomalies', {}, '[c0] top_anomalies()\nfrontend latency_ms z= +20.6'),
    tool('c1', 'get_metric', { service: 'cache', metric: 'latency_ms' }, `[c1] get_metric(cache, latency_ms)\n${'x'.repeat(300)}`),
    { type: 'tool', id: 'c2', name: 'get_logs', args: { service: 'cart' }, text: '', error: true },
  ];
  assert.deepEqual(trailOf(events), [
    { id: 'c0', call: 'top_anomalies()', saw: 'frontend latency_ms z= +20.6' },
    { id: 'c1', call: 'get_metric(cache, latency_ms)', saw: 'x'.repeat(140) },
    { id: 'c2', call: 'get_logs(cart)', saw: 'the call failed' },
  ]);
  const v = summarizeVerdict({ answer: 'cache', causes: [{ service: 'cache', confidence: 0.9, verified: true,
    evidence: ['c0', 'c1'], verify_note: 'c0, c1 show cache abnormal' }] });
  assert.deepEqual(v.causes[0].evidence, ['c0', 'c1']);
  assert.equal(v.causes[0].verify_note, 'c0, c1 show cache abnormal');
});

test("a drill that never finishes is stopped by one deadline for the whole run, inside Forge's 15 minutes", async () => {
  assert.ok(RUN_DEADLINE_MS < 15 * 60 * 1000);
  const c = clock();
  const RECORDED_AT_MS = 6.5 * 60 * 1000; // the recording ends late, then the agent never finishes
  const client = {
    startDrill: async () => ({ lab: 'L' }),
    labEvents: async () => (c.now() >= RECORDED_AT_MS
      ? { events: [{ type: 'lab', phase: 'window' }], next: 1 } : { events: [], next: 0 }),
    investigateLab: async () => ({ polling: true }),
    labAgent: async () => ({ events: [], next: 0 }),
  };
  await assert.rejects(runDrill(client, { service: 'payments', fault: 'latency' }, async () => {}, c), /too long/);
  assert.ok(c.now() <= RUN_DEADLINE_MS + 5000, `stopped at ${c.now() / 60000} min`);
});
