import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkStore, expectedFromFile, lookNext, readStore, runLocal, runStore, verifyFileFix, verifyStoreFix, PROGRESS_MS, RUN_DEADLINE_MS, runDrill, summarizeVerdict, trailOf } from '../src/run.js';
import { CHEAP, STRONG } from '../src/engine/agent.js';
import { readDoc, zscoreRanking } from '../src/engine/incident.js';
import { beganAt } from '../src/deploys.js';
import { SherlogError } from '../src/sherlog.js';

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
  assert.equal(summarizeVerdict({ causes: [{ service: 'cart', verified: true, verify_note: 'c3 show cart abnormal' }] }).causes[0].verify_note, 'c3 shows cart abnormal');
});

test("with Claude Opus out of reach the trail is Claude Haiku's, whose verdict went to a person, and the run keeps which model it could not reach", () => {
  const tool = (id, name, args, text) => ({ type: 'tool', id, name, args, text, error: false });
  const events = [
    tool('c0', 'top_anomalies', {}, '[c0] top_anomalies()\nhaiku saw this'),
    tool('c1', 'get_metric', { service: 'cart', metric: 'latency_ms' }, '[c1] get_metric(cart, latency_ms)\nhaiku saw that'),
    { type: 'handoff', from: CHEAP, to: STRONG, reason: 'unsure' },
    tool('c0', 'top_anomalies', {}, '[c0] top_anomalies()\nopus saw this'),
    { type: 'error', message: 'The investigation hit an unexpected error.' },
    { type: 'verdict', answer: null, causes: [], unreached: STRONG },
    { type: 'agent_end' },
  ];
  assert.deepEqual(trailOf(events).map((x) => x.saw), ['haiku saw this', 'haiku saw that']);
  assert.equal(summarizeVerdict(events[5]).unreached, STRONG);
  assert.equal('unreached' in summarizeVerdict({ causes: [] }), false);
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

// --- investigations inside Atlassian, with a scripted model and recorded store answers --------------------------

const parity = JSON.parse(readFileSync(new URL('./fixtures/engine-parity.json', import.meta.url), 'utf8'));
const SAMPLE = parity.incidents.sample.doc;
const DEMO = parity.stores['demo-store'];
const toolCall = (name, args) => ({ id: `t${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const answering = (service, metric = 'latency_ms', confidence = 0.9) => {
  const script = [[toolCall('get_metric', { service, metric })],
    [toolCall('submit_ranking', { causes: [{ service, fault_type: 'latency', reason: 'r', confidence, evidence: ['c1'] }], ticket_note: 'n', customer_update: 'u' })]];
  return async () => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: script.shift() } }] });
};
const recorded = (store) => async (url) => store.answers[new URL(url).searchParams.get('query')];

/** A store's answers built from a document's 120 readings ending at `end`, as Prometheus would give them. */
function answersFrom(doc, end) {
  const at = (k) => end - (119 - k) * 5;
  return async (url) => {
    const metric = new URL(url).searchParams.get('query').replace('sherlog_demo_', '');
    return { status: 'success', data: { resultType: 'matrix', result: Object.entries(doc.series).filter(([, m]) => metric in m).map(([service, m]) => ({
      metric: { service }, values: [[at(-1), String(m[metric][0])], ...m[metric].map((v, k) => [at(k), String(v)]), [at(120), String(m[metric][119])]] })) } };
  };
}

test('a file is investigated inside Atlassian: progress, then a verdict with its trail', async () => {
  const saved = [];
  const final = await runLocal(structuredClone(SAMPLE), answering('cache'), async (s) => { saved.push(s.phase); }, clock(), 'sample');
  assert.deepEqual(saved, ['investigating', 'done']);
  assert.equal(final.verdict.answer, 'cache');
  assert.equal(final.verdict.causes[0].fault, 'latency');
  assert.deepEqual(final.trail.map((t) => t.id), ['c0', 'c1']);
  // careful on this site (src/careful.js): an answer the model was under 85% sure of goes to a person with its first
  // suspect, as any hand-over does; one at 85% or more stands, and so does the same answer at Sherlog's usual bar
  const careful = { since: 'INC-9', right: 1, need: 3 };
  const none = async () => {};
  const held = await runLocal(structuredClone(SAMPLE), answering('cache', 'latency_ms', 0.82), none, clock(), 'upload', {}, { careful });
  assert.deepEqual([held.verdict.answer, held.verdict.escalation, held.verdict.causes[0].service, held.careful],
    [undefined, 'confidence 82% is below 85%', 'cache', careful]); // no answer, as on any hand-over
  assert.deepEqual([held.verdict.why_not, held.verdict.spread, held.verdict.blast], [undefined, undefined, undefined]);
  assert.ok(final.verdict.blast, 'an answer gets those checks');
  assert.equal((await runLocal(structuredClone(SAMPLE), answering('cache'), none, clock(), 'upload', {}, { careful })).verdict.answer, 'cache');
  const usual = await runLocal(structuredClone(SAMPLE), answering('cache', 'latency_ms', 0.82), none, clock(), 'upload');
  assert.deepEqual([usual.verdict.answer, usual.careful], ['cache', undefined]);
});

test("a run uses the models the chat carries (consumer.js chooses them from Forge LLMs' list)", async () => {
  const asked = [];
  const answer = answering('cache');
  const chat = Object.assign(async (req) => { asked.push(req.model); return answer(); }, { models: { cheap: 'claude-haiku-6', strong: 'claude-opus-6' } });
  const final = await runLocal(structuredClone(SAMPLE), chat, async () => {}, clock(), 'sample');
  assert.deepEqual([final.verdict.route, [...new Set(asked)]], [['claude-haiku-6'], ['claude-haiku-6']]);
});

/** A model scripted per model id, taking `ms` of the run's clock to answer each request; `asked` lists the models. */
function slowModel(c, ms, scripts) {
  const asked = [];
  const chat = async (req) => {
    asked.push(req.model);
    await c.sleep(ms);
    return { choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: scripts[req.model].shift() } }] };
  };
  return { chat, asked };
}
const submitting = (service) => [toolCall('submit_ranking', { causes: [{ service, fault_type: 'latency', reason: 'r', confidence: 0.9, evidence: ['c1'] }], ticket_note: 'n', customer_update: 'u' })];
const looking = (service) => [toolCall('get_metric', { service, metric: 'latency_ms' })];

test('a long investigation saves its trail as it goes, at most every 10 s, so it never looks stopped', async () => {
  const c = clock();
  const { chat } = slowModel(c, 6000, { [CHEAP]: [looking('cache'), looking('cart'), looking('cache'), looking('frontend'), submitting('cache')] });
  const saved = [];
  const final = await runLocal(structuredClone(SAMPLE), chat, async (s) => { saved.push({ ...s, at: c.now() }); }, c, 'sample');
  assert.equal(PROGRESS_MS, 10000);
  assert.deepEqual(saved.map((s) => [s.phase, s.trail?.length ?? null, s.at]),
    [['investigating', null, 0], ['investigating', 3, 12000], ['investigating', 5, 24000], ['done', 5, 30000]]);
  assert.deepEqual(saved[1].trail.map((t) => t.id), ['c0', 'c1', 'c2']);
  assert.deepEqual(saved[1].handoffs, []);
  assert.equal(final.verdict.answer, 'cache');
});

test('a hand-over to Claude Opus is saved at once, its trail starting afresh', async () => {
  const c = clock();
  const { chat, asked } = slowModel(c, 0, { [CHEAP]: [looking('cart'), submitting('cart')], [STRONG]: [looking('cache'), submitting('cache')] });
  const saved = [];
  await runLocal(structuredClone(SAMPLE), chat, async (s) => { saved.push(s); }, c, 'sample');
  assert.deepEqual(asked, [CHEAP, CHEAP, STRONG, STRONG]);
  assert.deepEqual(saved.map((s) => s.phase), ['investigating', 'investigating', 'done']);
  assert.deepEqual(saved[1].handoffs.map((h) => [h.from, h.to]), [[CHEAP, STRONG]]);
  assert.deepEqual(saved[1].trail.map((t) => t.call), ['top_anomalies()']);
});

test("Claude Opus out of reach: the run ends with Claude Haiku's verdict handed to a person, and Haiku's trail, the calls it cites", async (t) => {
  t.mock.method(console, 'error', () => {});
  const c = clock();
  const asked = [];
  const script = [looking('cart'), submitting('cart')];
  const chat = async (req) => {
    asked.push(req.model);
    if (req.model === STRONG) throw new TypeError('fetch failed');
    return { choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: script.shift() } }] };
  };
  const final = await runLocal(structuredClone(SAMPLE), chat, async () => {}, c, 'sample');
  assert.deepEqual(asked, [CHEAP, CHEAP, STRONG, STRONG, STRONG]);
  assert.deepEqual([final.phase, final.verdict.answer ?? null, final.verdict.escalation, final.verdict.unreached],
    ['done', null, 'the stronger model could not be reached, so a person decides', STRONG]);
  assert.deepEqual(final.verdict.causes.map((x) => [x.service, x.verified, x.evidence]), [['cart', true, ['c1']]]);
  assert.deepEqual(final.trail.map((x) => [x.id, x.call]), [['c0', 'top_anomalies()'], ['c1', 'get_metric(cart, latency_ms)']]);
  assert.deepEqual(final.handoffs.map((h) => h.to), [STRONG]);
  assert.ok(c.now() <= 6000, 'two retries, waiting at most 2 s and then 4 s');
});

test('a save that fails mid-run (a newer run took over) ends it with that error, before Claude is asked again', async () => {
  class Superseded extends Error {}
  const c = clock();
  const { chat, asked } = slowModel(c, PROGRESS_MS + 1, { [CHEAP]: [looking('cart'), submitting('cart')], [STRONG]: [looking('cache'), submitting('cache')] });
  let saves = 0;
  const save = async () => { saves += 1; if (saves === 2) throw new Superseded(); }; // only the first progress save fails
  await assert.rejects(runLocal(structuredClone(SAMPLE), chat, save, c, 'sample'), (err) => err instanceof Superseded);
  assert.deepEqual(asked, [CHEAP]); // never turned into a failed answer that Claude Opus then re-checks
  assert.equal(saves, 2);
});

test('telemetry with no alarm, or that is not a sherlog-incident/1 document, is refused with the reason', async () => {
  const healthy = parity.incidents.healthy.doc;
  await assert.rejects(runLocal(structuredClone(healthy), answering('cache'), async () => {}, clock(), 'upload'), /No alarm fired/);
  await assert.rejects(runLocal({ format: 'nope' }, answering('cache'), async () => {}, clock(), 'upload'), /refused: format must be/);
});

test("an incident from the demo store is read, investigated and scored against the demo's truth", async () => {
  const store = { url: 'https://sherlog-jade.vercel.app/demo/prometheus', demo: true };
  const final = await runStore(store, DEMO.end, answering('email', 'error_rate'), recorded(DEMO), async () => ({ root: 'email', fault: 'errors' }), async () => {}, clock());
  assert.equal(final.kind, 'monitoring');
  assert.equal(final.end, DEMO.end);
  assert.deepEqual(final.truth, { root: 'email', fault: 'errors', decoy: null, aiRight: true });
  const checked = await checkStore(store, DEMO.end, recorded(DEMO));
  assert.equal(checked.services.length, 11);
  assert.equal(checked.alarm, true);
});

test("a new incident's run starts 5 minutes before the store's own earliest firing alert, and says so", async () => {
  const store = { url: 'https://prom.example.com', config: { queries: Object.fromEntries(['latency_ms', 'error_rate', 'cpu_pct', 'memory_mb'].map((m) => [m, `sherlog_demo_${m}`])) } };
  const activeAt = DEMO.end - 300; // the incident was filed 6 minutes after the alert went active
  const asked = [];
  const get = async (url) => {
    asked.push(url);
    if (url.endsWith('/api/v1/alerts')) return { status: 'success', data: { alerts: [{ labels: { alertname: 'HighErrorRate' }, state: 'firing', activeAt: new Date(activeAt * 1000).toISOString() }] } };
    return recorded(DEMO)(url);
  };
  const final = await runStore(store, DEMO.end + 60, answering('email', 'error_rate'), get, null, async () => {}, clock(), true);
  assert.equal(final.end, DEMO.end); // the window ends 5 minutes after the alert's start
  assert.deepEqual(final.onset, { source: 'alert', alert: 'HighErrorRate', at: activeAt, guard: 0 });
  assert.equal(final.verdict.answer, 'email');
  // the four metrics' 10 minutes (beside them, Argo CD's and Flux's look-back before the outage: src/deploys.js)
  const metrics = asked.filter((u) => Object.values(store.config.queries).includes(new URL(u).searchParams.get('query')));
  assert.equal(metrics.length, 4);
  assert.equal(metrics.every((u) => u.includes('/query_range?') && Number(new URL(u).searchParams.get('end')) === DEMO.end + 5), true);

  // no alerts API: the 10 minutes up to the creation time (the onset guard is off, see src/onset.js)
  const noAlerts = async (url) => { if (url.endsWith('/api/v1/alerts')) throw new Error('404'); return recorded(DEMO)(url); };
  const fallback = await runStore(store, DEMO.end, answering('email', 'error_rate'), noAlerts, null, async () => {}, clock(), true);
  assert.equal(fallback.end, DEMO.end);
  assert.deepEqual(fallback.onset, { source: 'created', at: DEMO.end, guard: 0, why: 'unreadable' });
  // a run given its time, and the demo store (which has no alerts), never ask for them
  const given = await runStore(store, DEMO.end, answering('email', 'error_rate'), noAlerts, null, async () => {}, clock());
  assert.equal(given.onset, undefined);
});

test("a fix is verified on the team's own store: cleared when the readings are back to normal, not while broken", async () => {
  const store = { url: 'https://prom.example.com', config: { queries: Object.fromEntries(['latency_ms', 'error_rate', 'cpu_pct', 'memory_mb'].map((m) => [m, `sherlog_demo_${m}`])) } };
  const now = DEMO.end + 1800;
  const healthy = answersFrom(parity.incidents.healthy.doc, now);
  const get = (url) => (Number(new URL(url).searchParams.get('end')) > DEMO.end + 60 ? healthy(url) : recorded(DEMO)(url));
  assert.deepEqual(await verifyStoreFix(store, DEMO.end, now, get), { cleared: true, still_abnormal: [], method: 'monitoring' });
  const stillBroken = answersFrom(DEMO.doc, now); // the rollback changed nothing: the outage, as it was, is now
  const broken = await verifyStoreFix(store, DEMO.end, now, (url) => (Number(new URL(url).searchParams.get('end')) > DEMO.end + 60 ? stillBroken(url) : recorded(DEMO)(url)));
  assert.equal(broken.cleared, false);
  assert.ok(broken.still_abnormal.length);
});

// --- a team's own store, as real ones are ---------------------------------------------------------------------

const TEAM = parity.stores['team-store']; // catalog has nothing in the store; db and cache report no latency or errors
const teamStore = { url: 'https://prom.example.com', config: { queries: TEAM.queries, calls: TEAM.calls } };
const flat = (v) => Array(120).fill(v);
// the database reports no HTTP latency or errors, the API's CPU is summed over its cores, and the database's 100 MB
// of memory grows by 5 MB, under the simulator's fixed 6 MB floor (the engine of record's tests use the same store)
const SMALL = { series: { api: { latency_ms: flat(20), error_rate: flat(0), cpu_pct: flat(250), memory_mb: flat(300) },
  db: { cpu_pct: flat(40), memory_mb: [...Array(80).fill(100), ...Array(40).fill(105)] } } };
const small = { url: 'https://prom.example.com', config: { queries: TEAM.queries, calls: { api: ['db'], db: [] } } };
const END = DEMO.end;

test("a team's store where some services lack some metrics is read and investigated", async () => {
  const doc = await readStore(teamStore, TEAM.end, recorded(TEAM));
  assert.deepEqual(doc, TEAM.doc);
  assert.deepEqual(Object.keys(doc.series.db), ['cpu', 'memory']);
  assert.deepEqual(doc.calls.frontend, ['db', 'recommend', 'cart', 'checkout']); // catalog had no data: its callers call db
  const script = [[toolCall('get_metric', { service: 'db', metric: 'latency_ms' }), toolCall('get_metric', { service: 'email', metric: 'error_rate' })],
    [toolCall('submit_ranking', { causes: [{ service: 'email', fault_type: 'errors', reason: 'r', confidence: 0.9, evidence: ['c2'] }], ticket_note: 'n', customer_update: 'u' })]];
  const chat = async () => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: script.shift() } }] });
  const final = await runStore(teamStore, TEAM.end, chat, recorded(TEAM), null, async () => {}, clock());
  assert.equal(final.verdict.answer, 'email');
  // when the outage began is kept, though this store shows no deploy: the panel asks Teamwork Graph about it later
  assert.equal(final.deploy, undefined);
  assert.ok(Number.isFinite(final.began) && final.began < TEAM.end);
  assert.equal(final.began, beganAt(readDoc(TEAM.doc).alarm, TEAM.end));
  assert.equal(final.trail[1].saw, 'db does not report latency_ms; it reports cpu, memory');
  const checked = await checkStore(teamStore, TEAM.end, recorded(TEAM));
  assert.equal(checked.alarm, true);
  assert.ok(!checked.services.includes('catalog'));
});

test("a team's CPU past 100% is kept and its CPU and memory get no simulator floor; the demo store keeps both", async () => {
  const team = readDoc(await readStore(small, END, answersFrom(SMALL, END)));
  assert.deepEqual([...new Set(team.series.api.cpu)], [250]);
  assert.deepEqual(team.stats.get('db|memory'), [100, 1]); // flat: 1% of its level, not the simulator's 6 MB
  assert.notEqual(team.alarm, null);
  assert.equal(zscoreRanking(team)[0], 'db');
  const demoStore = { url: 'https://sherlog-jade.vercel.app/demo/prometheus', demo: true };
  const demo = readDoc(await readStore(demoStore, END, answersFrom(SMALL, END)));
  assert.deepEqual([...new Set(demo.series.api.cpu_pct)], [100]);
  assert.deepEqual(demo.stats.get('db|memory_mb'), [100, 6]);
  assert.equal(demo.alarm, null);
  assert.deepEqual(await readStore(demoStore, DEMO.end, recorded(DEMO)), DEMO.doc);
});

// --- "nothing stands out" (src/nothing-stands-out.js), a site's setting: SMALL's database grows 5 sd and stops there --

test('with the setting on, a run where nothing stands out ends there: no root cause, Claude not asked, the first look kept', async () => {
  const saved = [];
  let asked = 0;
  const final = await runStore({ ...small, nothingStandsOut: true }, END, async () => { asked += 1; }, answersFrom(SMALL, END), null,
    async (s) => { saved.push(s); }, clock());
  assert.equal(asked, 0);
  assert.deepEqual(saved.map((s) => s.phase), ['done']);
  assert.deepEqual(final.verdict, { causes: [], nothing: { why: 'weak', service: 'db', metric: 'memory', z: 5 } });
  assert.deepEqual(final.firstLook.suspects.map((s) => s.service), ['db']);
  assert.equal(final.reading, undefined);
  assert.equal(final.anyway, undefined);
});

test('a person can have Claude investigate anyway, and that run says so; with the setting off, nothing is stopped', async () => {
  const quiet = { ...small, nothingStandsOut: true };
  const anyway = await runStore(quiet, END, answering('db', 'memory'), answersFrom(SMALL, END), null, async () => {}, clock(), false, true);
  assert.equal(anyway.verdict.answer, 'db');
  assert.equal(anyway.anyway, true);
  for (const store of [small, { ...small, nothingStandsOut: 'yes' }]) {
    const off = await runStore(store, END, answering('db', 'memory'), answersFrom(SMALL, END), null, async () => {}, clock(), false, true);
    assert.equal(off.verdict.answer, 'db');
    assert.equal(off.anyway, undefined); // nothing was stopped, so there is nothing to have overruled
  }
  const file = await runLocal(await readStore(small, END, answersFrom(SMALL, END)), answering('db', 'memory'), async () => {}, clock(), 'upload');
  assert.equal(file.verdict.answer, 'db'); // a file is never stopped: the setting is the store's
});

test("a run whose last minute read shows no service's latency or error rate abnormal is marked so from its start; the verdict is Claude's as ever", async () => {
  const saved = [];
  const file = await runLocal(await readStore(small, END, answersFrom(SMALL, END)), answering('db', 'memory'), async (s) => { saved.push(s); }, clock(), 'upload');
  assert.deepEqual(saved.map((s) => [s.phase, s.quietLastMinute]), [['investigating', true], ['done', true]]);
  assert.deepEqual([file.verdict.answer, file.verdict.causes[0].confidence], ['db', 0.9]);
  const outage = await runLocal(structuredClone(SAMPLE), answering('cache'), async () => {}, clock(), 'sample');
  assert.equal('quietLastMinute' in outage, false); // its latency is abnormal to the end
});

test('a store with no series at all is refused; a reading no longer reported keeps a fix from clearing', async () => {
  await assert.rejects(readStore(small, END, answersFrom({ series: {} }, END)), /no data: none of the queries returned a series/);
  const now = END + 1800;
  const after = answersFrom({ series: { api: SMALL.series.api, db: { cpu_pct: flat(40) } } }, now);
  const get = (url) => (Number(new URL(url).searchParams.get('end')) > END + 60 ? after(url) : answersFrom(SMALL, END)(url));
  assert.deepEqual(await verifyStoreFix(small, END, now, get), { cleared: false, still_abnormal: ['db memory (no data now)'], method: 'monitoring' });
});

test('services left out of the call graph in a row, calling each other, are bridged with each callee once', async () => {
  const loop = { web: ['edge'], edge: ['lb', 'api'], lb: ['edge', 'db', 'api'], api: ['db'], db: [] };
  const store = { url: 'https://prom.example.com', config: { queries: TEAM.queries, calls: loop } };
  const doc = await readStore(store, END, answersFrom({ series: { ...SMALL.series, web: SMALL.series.api } }, END));
  assert.deepEqual(doc.calls, { web: ['db', 'api'], api: ['db'], db: [] });
});

// --- what a run keeps of the telemetry itself: the no-AI first look, and one reading's outline (src/evidence.js) ----

test('the no-AI first look is saved the moment a run starts investigating, and stays beside the verdict', async () => {
  const saved = [];
  const final = await runLocal(structuredClone(SAMPLE), answering('cache'), async (s) => { saved.push(s); }, clock(), 'sample');
  assert.equal(saved[0].phase, 'investigating');
  assert.equal(saved[0].verdict, undefined); // before Claude was asked anything
  assert.equal(saved[0].firstLook.by, 'graph');
  assert.deepEqual(saved[0].firstLook.suspects.map((s) => s.service), ['cache', 'cart', 'checkout']);
  assert.deepEqual(saved[0].firstLook.suspects[0], { service: 'cache', metric: 'latency_ms', normal: 2.03, now: 402 });
  assert.deepEqual(final.firstLook, saved[0].firstLook);
  assert.equal(final.verdict.answer, 'cache');
});

test("a finished run keeps a 24-point outline of the root cause's worst reading and its level at the alarm, and nothing else of the telemetry", async () => {
  const final = await runLocal(structuredClone(SAMPLE), answering('cache'), async () => {}, clock(), 'sample');
  assert.deepEqual(Object.keys(final.reading), ['service', 'metric', 'normal', 'now', 'nowPoint', 'before']);
  assert.deepEqual([final.reading.service, final.reading.metric, final.reading.normal], ['cache', 'latency_ms', 2.03]);
  // the level Claude read just after the alarm, as the first look keeps it, and the point of the outline it falls in
  assert.deepEqual([final.reading.now, final.reading.nowPoint], [final.firstLook.suspects[0].now, 19]);
  assert.equal(final.reading.before.length, 24);
  assert.equal(final.reading.before.at(-1), 402);
  // 120 readings of 4 metrics of 11 services went in; what is kept holds no array but that outline
  const arrays = [];
  JSON.stringify(final, (key, value) => { if (Array.isArray(value) && value.every((v) => typeof v === 'number') && value.length) arrays.push(key); return value; });
  assert.deepEqual(arrays, ['before']);
});

test('a run handed to a person names no root cause, so it keeps no reading', async () => {
  const unsure = (service) => [toolCall('submit_ranking', { causes: [{ service, fault_type: 'latency', reason: 'r', confidence: 0.5, evidence: ['c1'] }], ticket_note: 'n', customer_update: 'u' })];
  const { chat } = slowModel(clock(), 0, { [CHEAP]: [looking('cache'), unsure('cache')], [STRONG]: [looking('cache'), unsure('cache')] });
  const final = await runLocal(structuredClone(SAMPLE), chat, async () => {}, clock(), 'sample');
  assert.equal(final.verdict.answer, undefined);
  assert.match(final.verdict.escalation, /confidence 50% is below 80%/);
  assert.equal(final.reading, undefined);
  assert.equal(final.firstLook.suspects[0].service, 'cache'); // the first look is kept all the same
});

test("a fix check on the team's own store also outlines the charted reading as it is now", async () => {
  const store = { url: 'https://prom.example.com', config: { queries: Object.fromEntries(['latency_ms', 'error_rate', 'cpu_pct', 'memory_mb'].map((m) => [m, `sherlog_demo_${m}`])) } };
  const now = DEMO.end + 1800;
  const healthy = answersFrom(parity.incidents.healthy.doc, now);
  const get = (url) => (Number(new URL(url).searchParams.get('end')) > DEMO.end + 60 ? healthy(url) : recorded(DEMO)(url));
  const reading = { service: 'email', metric: 'error_rate', normal: 0.00125, before: Array(24).fill(0.3) };
  const found = await verifyStoreFix(store, DEMO.end, now, get, 0, reading);
  assert.equal(found.cleared, true);
  assert.equal(found.after.length, 24);
  assert.ok(Math.max(...found.after) < 0.05, `back to normal: ${found.after}`);
  // a reading the store no longer reports is not drawn; the check itself already says "no data now"
  const gone = await verifyStoreFix(store, DEMO.end, now, get, 0, { service: 'email', metric: 'no_such_metric' });
  assert.equal('after' in gone, false);
});

// --- "the outage's symptoms stopped": a fix check that does not clear, but whose symptoms did (fixFound) ----------

const HEALTHY = { latency_ms: 50, error_rate: 0.02, cpu_pct: 20, memory_mb: 300 };
const LOUD = { latency_ms: 500, error_rate: 0.6, cpu_pct: 90, memory_mb: 900 }; // far past any threshold
/** api calls pay, and cache stands apart: every reading healthy but `loud` ('service metric'), loud for the last 30
    ticks. `own`: each service's readings, when not all four. */
const docOf = (loud, own = null) => ({ format: 'sherlog-incident/1', tick_seconds: 5, calls: { api: ['pay'], pay: [], cache: [] },
  ...(own ? { metrics: Object.keys(HEALTHY).concat('disk') } : {}),
  series: Object.fromEntries(['api', 'pay', 'cache'].map((s) => [s, Object.fromEntries((own?.[s] ?? Object.keys(HEALTHY)).map((m) => [m,
    Array.from({ length: 120 }, (_, t) => (t >= 90 && loud.includes(`${s} ${m}`) ? (LOUD[m] ?? 9) : (HEALTHY[m] ?? 1)))]))])) });
// pay's errors reach api; cache is warming up its memory, which slows nobody down
const INCIDENT = docOf(['pay error_rate', 'api error_rate', 'cache memory_mb']);

test("a fix check whose symptoms stopped says so, and never clears: only another service's CPU or memory is still up", () => {
  assert.deepEqual(verifyFileFix(INCIDENT, docOf(['cache memory_mb']), null, 'pay'),
    { cleared: false, partly: true, still_abnormal: ['cache memory_mb'], method: 'upload' });
  assert.deepEqual(verifyFileFix(INCIDENT, docOf(['cache memory_mb', 'cache cpu_pct']), null, 'pay').partly, true);
  // everything back to normal is a verified fix, and nothing more
  assert.deepEqual(verifyFileFix(INCIDENT, docOf([]), null, 'pay'), { cleared: true, still_abnormal: [], method: 'upload' });
});

// --- a rollback that did not stop the outage: what it showed, and where to look next (lookNext) ---------------------

const STILL_FAILING = docOf(['pay error_rate', 'api error_rate']); // pay's errors still reach api; cache has settled

test('what fixed will look like is written from the incident alone, and the fix check is scored against it as written', () => {
  const name = (r) => `${r.service} ${r.metric}`;
  const expected = expectedFromFile(INCIDENT);
  // each reading abnormal at the incident's end: where it is, where it was when healthy, and the limit between them
  assert.deepEqual(expected.map(name).sort(), ['api error_rate', 'cache memory_mb', 'pay error_rate']);
  for (const r of expected) assert.ok(r.healthy < r.limit && r.limit < r.now, JSON.stringify(r));
  assert.deepEqual(expected.map((r) => [r.healthy, r.now]).sort(), [[0.02, 0.6], [0.02, 0.6], [300, 900]].sort());
  // after pay's rollback its errors and api's came back, and cache's memory did not
  const found = verifyFileFix(INCIDENT, docOf(['cache memory_mb']), null, 'pay', expected);
  assert.deepEqual(found.expected.map((r) => [name(r), r.now, r.back]).sort(),
    [['api error_rate', 0.02, true], ['cache memory_mb', 900, false], ['pay error_rate', 0.02, true]]);
  assert.deepEqual(found.expected.map((r) => r.limit), expected.map((r) => r.limit), 'the limits written down, not ones read again');
  // nothing fixed: none came back; and a reading that reports nothing now has not come back either
  assert.deepEqual(verifyFileFix(INCIDENT, INCIDENT, null, 'pay', expected).expected.map((r) => r.back), [false, false, false]);
  const all = Object.keys(HEALTHY);
  const silent = verifyFileFix(docOf(['pay error_rate'], { api: all, pay: all, cache: all }),
    docOf([], { api: all, pay: ['latency_ms', 'cpu_pct', 'memory_mb'], cache: all }), null, 'pay', [{ service: 'pay', metric: 'error_rate', limit: 0.1 }]);
  assert.deepEqual(silent.expected, [{ service: 'pay', metric: 'error_rate', limit: 0.1, now: null, back: false }]);
  // what the check itself finds never moves with what was written: a limit set absurdly high scores as back, and clears nothing
  const loose = verifyFileFix(INCIDENT, STILL_FAILING, null, 'pay', [{ service: 'pay', metric: 'error_rate', limit: 5 }]);
  assert.deepEqual([loose.expected[0].back, loose.cleared, loose.still_abnormal], [true, false, ['api error_rate', 'pay error_rate']]);
  // with nothing written down, nothing is scored
  assert.equal('expected' in verifyFileFix(INCIDENT, INCIDENT, null, 'pay'), false);
  assert.equal('expected' in verifyFileFix(INCIDENT, INCIDENT, null, 'pay', []), false);
});

test('at most eight readings are written down, the most abnormal first; an incident with nothing abnormal at its end has none to write', () => {
  const services = ['a', 'b', 'c'];
  const wide = { format: 'sherlog-incident/1', tick_seconds: 5, calls: { a: [], b: [], c: [] },
    series: Object.fromEntries(services.map((s, i) => [s, Object.fromEntries(Object.keys(HEALTHY).map((m) => [m,
      Array.from({ length: 120 }, (_, t) => HEALTHY[m] * (t >= 90 ? 2 + i : 1) + (t % 2 ? 0.01 : 0) * HEALTHY[m])]))])) };
  const expected = expectedFromFile(wide);
  assert.equal(expected.length, 8); // 12 readings are abnormal
  const over = (r) => (r.now - r.healthy) / (r.limit - r.healthy); // how far past its limit, in the limit's own distance from healthy
  assert.equal(expected[0].service, 'c', 'c moved furthest from healthy');
  assert.deepEqual(expected.map(over), expected.map(over).sort((x, y) => y - x));
  assert.throws(() => expectedFromFile(docOf([])), /no healthy baseline to judge the fix by/);
});

test('the wrong service rolled back and still abnormal: the service it calls that is still failing is where to look next', () => {
  assert.deepEqual(verifyFileFix(INCIDENT, STILL_FAILING, null, 'api'), { cleared: false, still_abnormal: ['api error_rate', 'pay error_rate'],
    method: 'upload', next: { back: false, next: 'pay', explains: 2, of: 2 } });
});

test('the wrong service rolled back and reading normal now: of what is still abnormal, the one that explains the most', () => {
  // pay explains itself and api, which calls it; api explains only itself
  assert.deepEqual(verifyFileFix(INCIDENT, STILL_FAILING, null, 'cache').next, { back: true, next: 'pay', explains: 2, of: 2 });
  // a service whose memory alone is up slows nobody down: it explains itself, not the caller that is failing
  assert.equal(verifyFileFix(INCIDENT, docOf(['api error_rate', 'pay memory_mb']), null, 'cache').next.explains, 1);
});

test('a service the rolled-back one calls only through others is named as such; one that cannot be seen now stops the pointer', () => {
  const chain = (doc) => ({ ...doc, calls: { api: ['pay'], pay: ['cache'], cache: [] } }); // api calls pay, which calls cache
  const failing = chain(docOf(['api error_rate', 'cache error_rate']));
  assert.deepEqual(verifyFileFix(failing, failing, null, 'api').next, { back: false, next: 'cache', explains: 2, of: 2, through: true });
  const direct = chain(docOf(['pay error_rate', 'cache error_rate']));
  assert.deepEqual(verifyFileFix(direct, direct, null, 'pay').next, { back: false, next: 'cache', explains: 2, of: 2 });
  // pay, which api calls, reports no error rate now: that nothing api calls is failing cannot be said
  const all = { api: Object.keys(HEALTHY), pay: Object.keys(HEALTHY), cache: Object.keys(HEALTHY) };
  const unseen = verifyFileFix(docOf(['api error_rate'], all), docOf(['api error_rate'], { ...all, pay: ['latency_ms', 'cpu_pct', 'memory_mb'] }), null, 'api');
  assert.deepEqual(unseen.still_abnormal, ['api error_rate', 'pay error_rate (no data now)']);
  assert.equal('next' in unseen, false);
  // cache, which api does not call, cannot be seen: what api calls can, and none of it is failing
  const elsewhere = verifyFileFix(docOf(['api error_rate'], all), docOf(['api error_rate'], { ...all, cache: ['latency_ms', 'cpu_pct', 'memory_mb'] }), null, 'api');
  assert.deepEqual(elsewhere.next, { back: false, next: null });
});

test('among services that explain as much, the more abnormal one is looked at first', () => {
  const louder = (service) => {
    const doc = docOf(['pay latency_ms', 'cache latency_ms']);
    return { ...doc, series: { ...doc.series, [service]: { ...doc.series[service], latency_ms: doc.series[service].latency_ms.map((v, t) => (t >= 90 ? 3 * v : v)) } } };
  };
  const incident = docOf(['pay latency_ms', 'cache latency_ms', 'api latency_ms']);
  assert.equal(verifyFileFix(incident, louder('cache'), null, 'api').next.next, 'cache');
  assert.equal(verifyFileFix(incident, louder('pay'), null, 'api').next.next, 'pay');
});

test('the right service rolled back and nothing changed: nothing it calls is failing, so no other service is named', () => {
  assert.deepEqual(verifyFileFix(INCIDENT, STILL_FAILING, null, 'pay').next, { back: false, next: null });
  // a caller that is still failing is no reason to look at it: slowness does not travel down to what a service calls
  assert.deepEqual(verifyFileFix(INCIDENT, docOf(['pay error_rate', 'api error_rate', 'cache error_rate']), null, 'pay').next, { back: false, next: null });
});

test('nothing is said of where to look when the fix cleared, when only the symptoms stopped, or when the rollback cannot be read', () => {
  assert.equal('next' in verifyFileFix(INCIDENT, docOf([]), null, 'pay'), false);
  assert.equal('next' in verifyFileFix(INCIDENT, docOf(['cache memory_mb']), null, 'pay'), false); // partly
  assert.equal('next' in verifyFileFix(INCIDENT, STILL_FAILING, null, null), false); // nobody said what was rolled back
  assert.equal('next' in verifyFileFix(INCIDENT, STILL_FAILING, null, 'billing'), false); // a service the telemetry does not hold
  // a reading of the rolled-back service has no data now: whether it came back cannot be seen
  const blind = docOf(['pay error_rate', 'api error_rate'], { api: ['latency_ms', 'cpu_pct', 'memory_mb'], pay: Object.keys(HEALTHY), cache: Object.keys(HEALTHY) });
  const seen = docOf(['pay error_rate', 'api error_rate', 'cache memory_mb'], { api: Object.keys(HEALTHY), pay: Object.keys(HEALTHY), cache: Object.keys(HEALTHY) });
  assert.deepEqual(verifyFileFix(seen, blind, null, 'api').still_abnormal, ['api error_rate (no data now)', 'pay error_rate']);
  assert.equal('next' in verifyFileFix(seen, blind, null, 'api'), false);
  // only readings with no data are left beside a rolled-back service that reads normal: nothing to point at
  assert.equal(lookNext({ measured: { api: [], pay: [] }, callers: { api: [], pay: ['api'] } }, null, ['pay error_rate (no data now)'], 'api'), null);
});

test("the symptoms did not stop while any latency or error rate is abnormal, or the rolled-back service's own readings", () => {
  const partly = (after, service = 'pay', before = INCIDENT) => verifyFileFix(before, after, null, service).partly ?? false;
  assert.equal(partly(docOf(['cache memory_mb', 'api latency_ms'])), false); // a latency anywhere
  assert.equal(partly(docOf(['cache memory_mb', 'pay error_rate'])), false); // the errors themselves
  assert.equal(partly(docOf(['cache memory_mb', 'pay cpu_pct'])), false); // the rolled-back service's own CPU
  assert.equal(partly(docOf(['cache memory_mb']), 'cache'), false); // rolling back the decoy leaves its memory: its own
  assert.equal(partly(docOf(['cache memory_mb']), null), false); // no service named
  assert.equal(partly(docOf(['cache memory_mb']), 'ghost'), false); // a service the incident does not have
  assert.equal(partly(docOf(['cache memory_mb']), 'constructor'), false); // nor one named like an object's own key
  // the incident showed no latency or error rise: there were no symptoms to stop, and a CPU or memory fault goes on
  assert.equal(partly(docOf(['cache memory_mb']), 'pay', docOf(['pay cpu_pct', 'cache memory_mb'])), false);
  // a service whose own errors were up in the incident is not one that slows nobody down
  assert.equal(partly(docOf(['api cpu_pct'])), false);
});

test('what is still abnormal elsewhere must be CPU or memory, read now, of a service that reports its latency or error rate', () => {
  const own = { api: ['latency_ms', 'error_rate'], pay: ['latency_ms', 'error_rate', 'cpu_pct'], cache: ['memory_mb', 'cpu_pct', 'disk'] };
  const before = docOf(['pay error_rate', 'api error_rate', 'cache memory_mb'], own);
  // cache reports no latency or error rate: whether it slows anyone down cannot be read
  assert.equal(verifyFileFix(before, docOf(['cache memory_mb'], own), null, 'pay').partly, undefined);
  const withRequests = { ...own, cache: ['latency_ms', 'memory_mb', 'disk'] };
  const incident = docOf(['pay error_rate', 'api error_rate', 'cache memory_mb'], withRequests);
  assert.equal(verifyFileFix(incident, docOf(['cache memory_mb'], withRequests), null, 'pay').partly, true);
  assert.equal(verifyFileFix(incident, docOf(['cache disk'], withRequests), null, 'pay').partly, undefined); // not CPU or memory
  const gone = verifyFileFix(incident, docOf([], { ...withRequests, cache: ['latency_ms', 'disk'] }), null, 'pay');
  assert.deepEqual([gone.still_abnormal, gone.partly], [['cache memory_mb (no data now)'], undefined]); // unseen is not stopped
});

// --- logs from an optional Loki beside the store (src/loki.js): read, or not, and the run goes on either way --------

const LOKI = { url: 'https://logs.example.com', query: '{service_name="$service"}' };
const ns = (tick) => String(BigInt((END - 595 + tick * 5) * 1000) * 1_000_000n); // a moment of tick `tick` of the 10 minutes read
const lokiAnswering = (by, asked = []) => async (url) => {
  asked.push(new URL(url));
  const service = new URL(url).searchParams.get('query').match(/"(.*)"/)[1];
  return { status: 'success', data: { resultType: 'streams', result: by[service] ? [{ stream: { service_name: service }, values: by[service] }] : [] } };
};
const quietLog = (t) => t.mock.method(console, 'log', () => {});

test("with a Loki in settings, a run reads each service's warning and error lines up to just after the alarm, for Claude's logs tool", async () => {
  const asked = [];
  const lines = { db: [[ns(119), 'ERROR db: out of memory, too late to be read'], [ns(83), 'ERROR db: out of memory'], [ns(82), 'WARN db: heap at 95%'],
    [ns(10), 'DEBUG db: vacuum done']] };
  const script = [[toolCall('get_logs', { service: 'db' })],
    [toolCall('submit_ranking', { causes: [{ service: 'db', fault_type: 'memory', reason: 'r', confidence: 0.9, evidence: ['c1'] }], ticket_note: 'n', customer_update: 'u' })]];
  const chat = async () => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: script.shift() } }] });
  const final = await runStore({ ...small, loki: LOKI }, END, chat, answersFrom(SMALL, END), null, async () => {}, clock(), false, false, lokiAnswering(lines, asked));
  assert.deepEqual(asked.map((u) => u.searchParams.get('query')), ['{service_name="api"}', '{service_name="db"}']);
  const alarm = readDoc(await readStore(small, END, answersFrom(SMALL, END))).alarm;
  assert.equal(asked[0].searchParams.get('end'), ns(alarm + 5)); // up to the end of the tick Claude's tools read to: the alarm + 4
  assert.deepEqual(final.logs, { read: true, lines: 2, services: 1 });
  assert.equal(final.verdict.answer, 'db'); // the logs tool's lines cite db twice, so the verifier accepts it from them
  assert.match(final.trail.find((c) => c.call === 'get_logs(db)').saw, /^2 WARN\/ERROR and 0 INFO lines in the last \d+ min; newest 2:$/);
  assert.doesNotMatch(JSON.stringify(final), /out of memory|heap/); // what is kept quotes no log line of its own
});

test("lines from a Loki answer that begins after the healthy minutes are no evidence: the run says so, and a suspect they alone support goes to a person", async () => {
  // db's newest 500 lines begin in tick 70: its healthy minutes were not read, so its two errors cannot be held to them
  const chatter = Array.from({ length: 498 }, (_, i) => [ns(70 + Math.floor(i / 50)), `DEBUG db: checkpoint ${i}`]);
  const lines = { db: [[ns(83), 'ERROR db: out of memory'], [ns(82), 'WARN db: heap at 95%'], ...chatter] };
  const turns = () => [[toolCall('get_logs', { service: 'db' })],
    [toolCall('submit_ranking', { causes: [{ service: 'db', fault_type: 'memory', reason: 'r', confidence: 0.9, evidence: ['c1'] }], ticket_note: 'n', customer_update: 'u' })]];
  let script = [];
  const chat = async () => { // each model in turn reads db's log and names db on it alone
    if (!script.length) script = turns();
    return { choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: script.shift() } }] };
  };
  const final = await runStore({ ...small, loki: LOKI }, END, chat, answersFrom(SMALL, END), null, async () => {}, clock(), false, false, lokiAnswering(lines));
  assert.deepEqual(final.logs, { read: true, lines: 2, services: 1, cut: ['db'], from: { db: 71 }, unbased: ['db'] });
  assert.deepEqual([final.verdict.answer ?? null, final.verdict.causes[0].service, final.verdict.causes[0].verified], [null, 'db', false]);
  assert.match(final.trail.find((c) => c.call === 'get_logs(db)').saw, /^2 WARN\/ERROR and 0 INFO lines/); // Claude still read them
});

test('a Loki that fails leaves the run on the metrics, and the run says the logs were not read, and why', async (t) => {
  quietLog(t);
  const store = { ...small, loki: LOKI };
  const failing = async () => { throw new SherlogError('Loki answered 401: check its token in Sherlog settings.'); };
  const final = await runStore(store, END, answering('db', 'memory'), answersFrom(SMALL, END), null, async () => {}, clock(), false, false, failing);
  assert.equal(final.verdict.answer, 'db');
  assert.deepEqual(final.logs, { read: false, why: 'Loki answered 401: check its token in Sherlog settings.' });
  const metric = async () => ({ status: 'success', data: { resultType: 'matrix', result: [] } });
  const wrong = await runStore(store, END, answering('db', 'memory'), answersFrom(SMALL, END), null, async () => {}, clock(), false, false, metric);
  assert.match(wrong.logs.why, /^The LogQL gave a matrix result, not log lines/);
  const thrown = await runStore(store, END, answering('db', 'memory'), answersFrom(SMALL, END), null, async () => {}, clock(), false, false,
    async () => { throw 'socket hang up'; });
  assert.deepEqual(thrown.logs, { read: false, why: 'socket hang up' });
});

test('with no Loki, from the demo store, or with no alarm to investigate, Loki is never asked', async () => {
  const never = async (url) => { throw new Error(`asked ${url}`); };
  const plain = await runStore(small, END, answering('db', 'memory'), answersFrom(SMALL, END), null, async () => {}, clock(), false, false, never);
  assert.equal(plain.logs, undefined);
  const demo = await runStore({ url: 'https://sherlog-jade.vercel.app/demo/prometheus', demo: true, loki: LOKI }, DEMO.end, answering('email', 'error_rate'),
    recorded(DEMO), async () => ({ root: 'email', fault: 'errors' }), async () => {}, clock(), false, false, never);
  assert.equal(demo.logs, undefined);
  const calm = { series: { api: { latency_ms: flat(20), error_rate: flat(0), cpu_pct: flat(250), memory_mb: flat(300) }, db: { cpu_pct: flat(40), memory_mb: flat(100) } } };
  await assert.rejects(runStore({ ...small, loki: LOKI }, END, answering('db', 'memory'), answersFrom(calm, END), null, async () => {}, clock(), false, false, never),
    /No alarm fired/);
});
