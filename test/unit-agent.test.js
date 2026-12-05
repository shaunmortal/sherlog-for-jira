// The investigating agent, one promise at a time, on the smallest outage there is: two services, api calling db,
// and db's one metric doubling at tick 60. A scripted model stands in for Atlassian's Claude. Pinned here: what the
// model is sent, what happens to each kind of reply, every failure in its exact words, the retry rules, and what
// the auto route adds around the two models.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDoc } from '../src/engine/incident.js';
import { toolsFor } from '../src/engine/tools.js';
import { CHEAP, LlmUnavailable, STRONG, investigate, investigateAuto, patient } from '../src/engine/agent.js';
import { SherlogError } from '../src/sherlog.js';

const steady = (level) => Array(120).fill(level);
const doc = (dbQps) => ({
  format: 'sherlog-incident/1', tick_seconds: 5, calls: { api: ['db'], db: [] }, metrics: ['qps'],
  series: { api: { qps: steady(100) }, db: { qps: dbQps } },
});
/** db's qps doubles at tick 60: the alarm fires, and the opening call c0 already shows db abnormal. */
const outage = () => readDoc(doc([...Array(60).fill(100), ...Array(60).fill(200)]));
const quiet = () => readDoc(doc(steady(100)));

const toolCall = (name, args, id = `call-${name}`) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const USAGE = { input_tokens: 100, output_tokens: 10 };
/** A reply from the model: these tool calls, with this text. */
const reply = (toolCalls, content = [], usage = USAGE) => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content, tool_calls: toolCalls } }], usage });
const ranking = (confidence = 0.9) => ({
  causes: [{ service: 'db', fault_type: 'unknown', reason: 'its qps doubled', confidence, evidence: ['c0'] }],
  ticket_note: 'db doubled its qps.', customer_update: 'Some requests are slow.',
});
const submits = (confidence) => reply([toolCall('submit_ranking', ranking(confidence))]);
const looksAtDb = () => reply([toolCall('get_metric', { service: 'db', metric: 'qps' })]);

/** A model that gives these answers in order (an Error is thrown instead), recording each request. */
function scripted(...answers) {
  const asked = [];
  const chat = async (request) => {
    asked.push(request);
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { chat, asked };
}
/** One model's investigation of the outage, with every event it emitted. */
async function run(inc, chat) {
  const events = [];
  const verdict = await investigate(inc, chat, 'model-x', (event) => { events.push(event); return event; });
  return { events, verdict };
}
const withStatus = (status) => Object.assign(new Error(`status ${status}`), { status });

// --- how an investigation opens -------------------------------------------------------------------------------

test('with no alarm there is nothing to investigate: an error says so, the verdict has no suspects, and the model is never asked', async () => {
  const { chat, asked } = scripted();

  const { events, verdict } = await run(quiet(), chat);

  assert.deepEqual(events[0], { type: 'error', message: 'No alarm fired, so there is nothing to investigate.' });
  assert.deepEqual([verdict.type, verdict.answer, verdict.escalation, verdict.calls], ['verdict', null, 'no suspects submitted', 0]);
  assert.equal(asked.length, 0);
});

test('an investigation opens with the strongest deviations as call c0, emitted as a tool event', async () => {
  const { events } = await run(outage(), scripted(submits()).chat);

  assert.deepEqual(events[0], {
    type: 'tool', id: 'c0', name: 'top_anomalies', args: {}, error: false,
    text: '[c0] top_anomalies()\ndb         qps         z=+100.0   normal 100 -> now 200\napi        qps         z=  +0.0   normal 100 -> now 100',
  });
});

test('the model is first sent the system prompt, then the alert carrying what c0 showed', async () => {
  const { chat, asked } = scripted(submits());

  const { events } = await run(outage(), chat);

  const [system, alert] = asked[0].messages;
  assert.deepEqual([system.role, alert.role, asked[0].messages.length], ['system', 'user', 2]);
  assert.match(system.content, /^You are the on-call engineer for a system built from 2 services\./);
  assert.match(alert.content, /^ALERT: /);
  assert.ok(alert.content.includes(events[0].text));
});

test('each request names the model it is for and allows 16000 tokens of answer', async () => {
  const { chat, asked } = scripted(submits());

  await run(outage(), chat);

  assert.deepEqual([asked[0].model, asked[0].max_completion_tokens], ['model-x', 16000]);
});

test('the four tools are offered as functions, each with its name, description and argument schema', async () => {
  const inc = outage();
  const { chat, asked } = scripted(submits());

  await run(inc, chat);

  assert.deepEqual(asked[0].tools.map((t) => [t.type, t.function.name]),
    [['function', 'get_metric'], ['function', 'get_logs'], ['function', 'get_dependencies'], ['function', 'submit_ranking']]);
  const schema = toolsFor(inc)[0];
  assert.deepEqual(asked[0].tools[0].function, { name: 'get_metric', description: schema.description, parameters: schema.input_schema });
});

// --- what becomes of a reply ----------------------------------------------------------------------------------

test("the model's turn is kept in the conversation as the assistant's, with the calls it made", async () => {
  const { chat, asked } = scripted(looksAtDb(), submits());

  await run(outage(), chat);

  assert.deepEqual(asked[1].messages.at(-2), { role: 'assistant', content: '', tool_calls: [toolCall('get_metric', { service: 'db', metric: 'qps' })] });
});

test('what the model wrote as plain text is kept as it wrote it', async () => {
  const { chat, asked } = scripted(reply([toolCall('get_logs', { service: 'db' })], 'Let me read the logs.'), submits());

  await run(outage(), chat);

  assert.equal(asked[1].messages.at(-2).content, 'Let me read the logs.');
});

test('of a reply in parts, the text parts are joined and every other part is dropped', async () => {
  const parts = [{ type: 'text', text: 'Let me ' }, { type: 'thinking', text: 'hidden' }, null, { type: 'text', text: 'look.' }];
  const { chat, asked } = scripted(reply([toolCall('get_logs', { service: 'db' })], parts), submits());

  await run(outage(), chat);

  assert.equal(asked[1].messages.at(-2).content, 'Let me look.');
});

test('a reply with no content at all is kept as empty text', async () => {
  const { chat, asked } = scripted(reply([toolCall('get_logs', { service: 'db' })], null), submits());

  await run(outage(), chat);

  assert.equal(asked[1].messages.at(-2).content, '');
});

test('two tool calls in one reply are both run, numbered c1 and c2, and each answered under its own call id', async () => {
  const both = reply([toolCall('get_metric', { service: 'db', metric: 'qps' }, 'call-a'), toolCall('get_logs', { service: 'db' }, 'call-b')]);
  const { chat, asked } = scripted(both, submits());

  const { events } = await run(outage(), chat);

  assert.deepEqual(events.filter((e) => e.type === 'tool').map((e) => [e.id, e.name]), [['c0', 'top_anomalies'], ['c1', 'get_metric'], ['c2', 'get_logs']]);
  assert.deepEqual(asked[1].messages.slice(-2), [
    { role: 'tool', tool_call_id: 'call-a', content: events[1].text },
    { role: 'tool', tool_call_id: 'call-b', content: events[2].text },
  ]);
});

test('arguments that arrive as an object, not as JSON text, are used as they are', async () => {
  const asObject = { id: 'call-1', type: 'function', function: { name: 'get_metric', arguments: { service: 'db', metric: 'qps' } } };

  const { events } = await run(outage(), scripted(reply([asObject]), submits()).chat);

  assert.match(events[1].text, /^\[c1\] get_metric\(db, qps\)\n/);
});

test('a tool call with no arguments is run with none, and the tool says what it is missing', async () => {
  const bare = { id: 'call-1', type: 'function', function: { name: 'get_dependencies' } };

  const { events } = await run(outage(), scripted(reply([bare]), submits()).chat);

  assert.equal(events[1].text, '[c1] error: unknown service None; known: api, db');
});

test('a tool that exists but is not on offer is answered with an error, not run', async () => {
  const { events } = await run(outage(), scripted(reply([toolCall('top_anomalies', {})]), submits()).chat);

  assert.deepEqual(events[1], { type: 'tool', id: 'c1', name: 'top_anomalies', args: {}, text: "[c1] error: tool 'top_anomalies' is not available", error: true });
});

test('the error from a tool that is not on offer is no evidence: a suspect citing only it fails the check', async () => {
  const citesTheError = { ...ranking(), causes: [{ ...ranking().causes[0], evidence: ['c1'] }] };

  const { verdict } = await run(outage(), scripted(reply([toolCall('read_secrets', {})]), reply([toolCall('submit_ranking', citesTheError)])).chat);

  assert.deepEqual([verdict.answer, verdict.causes[0].verify_note], [null, 'none of c1 shows db abnormal']);
});

test('a tool call that names no function is answered as a tool that is not available', async () => {
  const { events } = await run(outage(), scripted(reply([{ id: 'call-1', type: 'function' }]), submits()).chat);

  assert.equal(events[1].text, '[c1] error: tool None is not available');
});

test('a model that answers without calling a tool is told to submit, and its turn carries no tool calls', async () => {
  const { chat, asked } = scripted(reply(undefined, 'I think it is db.'), submits());

  await run(outage(), chat);

  assert.deepEqual(asked[1].messages.slice(-2), [
    { role: 'assistant', content: 'I think it is db.' },
    { role: 'user', content: 'Call submit_ranking now with your best ranking.' },
  ]);
});

test('a reply with no choices in it is treated as a turn with no tool calls', async () => {
  const { chat, asked } = scripted({}, submits());

  const { verdict } = await run(outage(), chat);

  assert.equal(asked[1].messages.at(-1).content, 'Call submit_ranking now with your best ranking.');
  assert.equal(verdict.answer, 'db');
});

test('the budget warning comes after the eighth round of tool calls, not the seventh', async () => {
  const { chat, asked } = scripted(...Array.from({ length: 8 }, looksAtDb), submits());

  await run(outage(), chat);

  assert.equal(asked[7].messages.at(-1).role, 'tool');
  assert.deepEqual(asked[8].messages.at(-1), { role: 'user', content: 'Tool budget used up: call submit_ranking now.' });
});

// --- the submission -------------------------------------------------------------------------------------------

test('a submission becomes the verdict, verified against the calls made so far', async () => {
  const { verdict } = await run(outage(), scripted(submits()).chat);

  assert.deepEqual([verdict.answer, verdict.causes[0].verify_note, verdict.calls], ['db', 'c0 show db abnormal', 1]);
});

test('the verdict carries the tokens in and out, the number of model calls, and the model', async () => {
  const second = { ...submits(), usage: { input_tokens: 50, output_tokens: 5 } };

  const { verdict } = await run(outage(), scripted(looksAtDb(), second).chat);

  assert.deepEqual(verdict.usage, { input_tokens: 150, output_tokens: 15, model_calls: 2 });
  assert.equal(verdict.model, 'model-x');
});

test('a reply that reports no usage still counts as a model call, of zero tokens', async () => {
  const { verdict } = await run(outage(), scripted({ ...submits(), usage: undefined }).chat);

  assert.deepEqual(verdict.usage, { input_tokens: 0, output_tokens: 0, model_calls: 1 });
});

test('a submission alongside other tool calls ends the investigation at once: the other calls are not run', async () => {
  const mixed = reply([toolCall('get_metric', { service: 'db', metric: 'qps' }), toolCall('submit_ranking', ranking())]);

  const { events, verdict } = await run(outage(), scripted(mixed).chat);

  assert.deepEqual(events.map((e) => e.type), ['tool', 'verdict']);
  assert.equal(verdict.calls, 1);
});

test('a submission whose arguments are a list counts as no suspects', async () => {
  const { verdict } = await run(outage(), scripted(reply([toolCall('submit_ranking', ['db'])])).chat);

  assert.equal(verdict.escalation, 'no suspects submitted');
});

test('a submission whose arguments are null counts as no suspects', async () => {
  const { verdict } = await run(outage(), scripted(reply([toolCall('submit_ranking', null)])).chat);

  assert.equal(verdict.escalation, 'no suspects submitted');
});

test('a submission whose arguments are bare text counts as no suspects', async () => {
  const { verdict } = await run(outage(), scripted(reply([toolCall('submit_ranking', 'db')])).chat);

  assert.equal(verdict.escalation, 'no suspects submitted');
});

test('a suspect citing a call that was never made, even one named constructor, fails the check, not the investigation', async (t) => {
    t.mock.method(console, 'error', () => {});
    const citesNothingReal = { ...ranking(), causes: [{ ...ranking().causes[0], evidence: ['constructor'] }] };

    const { verdict } = await run(outage(), scripted(reply([toolCall('submit_ranking', citesNothingReal)])).chat);

    assert.equal(verdict.escalation, 'top suspect failed verification (cited call(s) constructor were never made)');
  });

test('a model that refuses ends the investigation with an error that says so, and a verdict with no suspects', async () => {
  const refusal = { choices: [{ finish_reason: 'refusal', message: { role: 'assistant', content: [], tool_calls: [toolCall('submit_ranking', ranking())] } }], usage: USAGE };
  const { chat, asked } = scripted(refusal, submits());

  const { events, verdict } = await run(outage(), chat);

  assert.deepEqual(events[1], { type: 'error', message: 'The model declined to continue this investigation.' });
  assert.deepEqual([verdict.answer, verdict.escalation, verdict.usage.model_calls], [null, 'no suspects submitted', 1]);
  assert.equal(asked.length, 1);
});

// --- failures -------------------------------------------------------------------------------------------------

test("a rate limit from Atlassian's Claude stops the run, saying to try again in a minute", async () => {
  await assert.rejects(run(outage(), scripted(withStatus(429)).chat),
    (err) => err instanceof SherlogError && err.message === "Atlassian's Claude rate limit was reached; try again in a minute.");
});

test("a 401 stops the run, saying the app may not use Atlassian's Claude", async () => {
  await assert.rejects(run(outage(), scripted(withStatus(401)).chat), { message: "This app may not use Atlassian's Claude models right now." });
});

test('any other error status stops the run, saying which status it was', async () => {
  await assert.rejects(run(outage(), scripted(withStatus(500)).chat), { message: "Atlassian's Claude answered with an error (500)." });
});

test("the run's own errors, such as its deadline, pass through unchanged", async () => {
  const deadline = new SherlogError('The investigation ran out of time.');

  await assert.rejects(run(outage(), scripted(deadline).chat), (err) => err === deadline);
});

test('an unexpected failure is reported as an error event in plain words, never a stack trace', async (t) => {
  t.mock.method(console, 'error', () => {});

  const { events } = await run(outage(), scripted(new TypeError("Cannot read properties of undefined (reading 'slice')")).chat);

  assert.deepEqual(events[1], { type: 'error', message: 'The investigation hit an unexpected error.' });
});

test('an unexpected failure is logged with the model and what went wrong', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});

  await run(outage(), scripted(new TypeError('boom')).chat);

  assert.deepEqual(logged.mock.calls[0].arguments, ['sherlog investigation failed', 'model-x', '', 'boom']);
});

test('even a failure that is no error object, a thrown null, ends in a hand-over that says the investigation failed', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});

  const { verdict } = await run(outage(), async () => { throw null; });

  assert.equal(verdict.escalation, 'investigation failed: The investigation hit an unexpected error.');
  assert.deepEqual(logged.mock.calls[0].arguments, ['sherlog investigation failed', 'model-x', '', null]);
});

// --- patient: retrying a busy model ---------------------------------------------------------------------------

test('a model that answers at once is not made to wait, and gets the request untouched', async () => {
  const { chat, asked } = scripted('the answer');
  const waits = [];
  const request = { model: 'model-x', messages: [] };

  const answer = await patient(chat, async (ms) => { waits.push(ms); })(request);

  assert.equal(answer, 'the answer');
  assert.equal(asked[0], request);
  assert.deepEqual(waits, []);
});

test('with no random source given, the first wait still falls within its 2 s of jitter', async () => {
  const waits = [];

  await patient(scripted(withStatus(503), 'the answer').chat, async (ms) => { waits.push(ms); })({});

  assert.equal(waits.length, 1);
  assert.ok(Number.isInteger(waits[0]) && waits[0] >= 0 && waits[0] <= 2000);
});

test('a model still down after two retries is unavailable, in words that say what Atlassian answered', async () => {
  const { chat, asked } = scripted(withStatus(503), withStatus(503), withStatus(503), 'never reached');

  await assert.rejects(patient(chat, async () => {}, () => 0)({}),
    (err) => err instanceof LlmUnavailable && err instanceof SherlogError && err.message === "Atlassian's Claude answered with an error (503).");
  assert.equal(asked.length, 3);
});

/** What a call lost on the way throws: no status, as a dropped connection gives. */
const lost = () => new TypeError('fetch failed');

test('a call lost with no status is tried again with the same jitter, and the answer that then comes is returned', async () => {
  const { chat, asked } = scripted(lost(), lost(), 'the answer');
  const waits = [];

  const answer = await patient(chat, async (ms) => { waits.push(ms); }, () => 0.5)({});

  assert.equal(answer, 'the answer');
  assert.deepEqual(waits, [1000, 2000]);
  assert.equal(asked.length, 3);
});

test('a call still lost after two retries is passed on untouched, not as unavailable', async () => {
  const last = lost();
  const { chat, asked } = scripted(lost(), lost(), last, 'never reached');

  await assert.rejects(patient(chat, async () => {}, () => 0)({}), (err) => err === last && !(err instanceof SherlogError));
  assert.equal(asked.length, 3);
});

test('an error status that is not busy or down is passed on at once, untouched and unretried', async () => {
  const bad = withStatus(400);
  const { chat, asked } = scripted(bad, 'never reached');

  await assert.rejects(patient(chat, async () => {})({}), (err) => err === bad);
  assert.equal(asked.length, 1);
});

test('a thrown null, which has no status either, is passed on as it is after the retries', async () => {
  let asked = 0;

  await assert.rejects(patient(async () => { asked += 1; throw null; }, async () => {})({}), (err) => err === null);
  assert.equal(asked, 3);
});

// --- the auto route -------------------------------------------------------------------------------------------

test("the cheap model is Atlassian's Claude Haiku and the strong one its Claude Opus, asked in that order", async () => {
  const { chat, asked } = scripted(submits(0.5), submits(0.9));

  await investigateAuto(outage(), chat);

  assert.deepEqual(asked.map((request) => request.model), ['claude-haiku-5-5', 'claude-opus-5-5']);
});

test('a hand-over says from which model to which, why, and what the first one used', async () => {
  const events = await investigateAuto(outage(), scripted(submits(0.5), submits(0.9)).chat);

  assert.deepEqual(events.find((e) => e.type === 'handoff'), {
    type: 'handoff', from: CHEAP, to: STRONG, reason: 'confidence 50% is below 80%', usage: { input_tokens: 100, output_tokens: 10, model_calls: 1 },
  });
});

test('after a hand-over the final verdict keeps what the first model used beside its own usage', async () => {
  const strong = { ...submits(0.9), usage: { input_tokens: 700, output_tokens: 70 } };

  const events = await investigateAuto(outage(), scripted(submits(0.5), strong).chat);

  const verdict = events.find((e) => e.type === 'verdict');
  assert.deepEqual(verdict.first_usage, { input_tokens: 100, output_tokens: 10, model_calls: 1 });
  assert.deepEqual(verdict.usage, { input_tokens: 700, output_tokens: 70, model_calls: 1 });
});

test('a cheap verdict that stands is final: no hand-over, and no first usage to keep', async () => {
  const events = await investigateAuto(outage(), scripted(submits(0.9)).chat);

  assert.deepEqual(events.map((e) => e.type), ['tool', 'verdict', 'agent_end']);
  assert.equal('first_usage' in events[1], false);
});

test('a final verdict with no answer carries the update flags, but no blast radius and no why-not', async () => {
  const events = await investigateAuto(outage(), scripted(submits(0.5), submits(0.5)).chat);

  const verdict = events.find((e) => e.type === 'verdict');
  assert.deepEqual([verdict.answer, verdict.update_flags, 'blast' in verdict, 'why_not' in verdict], [null, [], false, false]);
});

test('every event reaches onEvent as it is emitted, in the order the events are returned', async () => {
  const seen = [];

  const events = await investigateAuto(outage(), scripted(looksAtDb(), submits(0.9)).chat, (event) => seen.push(event));

  assert.equal(seen.length, 4);
  assert.deepEqual(seen, events);
});

test('with no alarm both models are spared, and the result is a hand-over with no suspects', async () => {
  const { chat, asked } = scripted();

  const events = await investigateAuto(quiet(), chat);

  assert.deepEqual(events.map((e) => e.type), ['error', 'handoff', 'error', 'verdict', 'agent_end']);
  assert.equal(events[3].escalation, 'no suspects submitted');
  assert.equal(asked.length, 0);
});

// --- the strong model out of reach --------------------------------------------------------------------------------

const noWait = (chat) => patient(chat, async () => {}, () => 0);

test("the strong model's calls lost through the retries: the cheap model's verdict goes to a person, its suspects and checked evidence kept", async (t) => {
  t.mock.method(console, 'error', () => {});
  const alone = await run(outage(), scripted(submits(0.5)).chat);
  const { chat, asked } = scripted(submits(0.5), lost(), lost(), lost());

  const events = await investigateAuto(outage(), noWait(chat));

  const verdict = events.find((e) => e.type === 'verdict');
  assert.deepEqual(asked.map((r) => r.model), [CHEAP, STRONG, STRONG, STRONG]);
  assert.deepEqual([verdict.answer, verdict.escalation, verdict.route, verdict.unreached, verdict.model],
    [null, 'the stronger model could not be reached, so a person decides', [CHEAP, STRONG], STRONG, CHEAP]);
  assert.deepEqual(verdict.causes, alone.verdict.causes);
  assert.equal(verdict.causes[0].verified, true);
  assert.deepEqual([verdict.ticket_note, verdict.update_flags, 'blast' in verdict, 'why_not' in verdict], ['db doubled its qps.', [], false, false]);
  assert.deepEqual(events.map((e) => e.type), ['tool', 'handoff', 'tool', 'error', 'verdict', 'agent_end']);
});

test('a call to the strong model lost once and then answered: its verdict is final, as if nothing was lost', async () => {
  const { chat } = scripted(submits(0.5), lost(), submits(0.9));

  const events = await investigateAuto(outage(), noWait(chat));

  const verdict = events.find((e) => e.type === 'verdict');
  assert.deepEqual([verdict.answer, verdict.model, verdict.route, 'unreached' in verdict], ['db', STRONG, [CHEAP, STRONG], false]);
});

test('an error status from the strong model still stops the run: only a call lost with no status is handed over', async () => {
  await assert.rejects(investigateAuto(outage(), noWait(scripted(submits(0.5), withStatus(403)).chat)),
    (err) => err instanceof SherlogError && !(err instanceof LlmUnavailable) && err.message === "This app may not use Atlassian's Claude models right now.");
  await assert.rejects(investigateAuto(outage(), noWait(scripted(submits(0.5), withStatus(503), withStatus(503), withStatus(503)).chat)),
    (err) => err instanceof LlmUnavailable);
});

test('with no verdict from the cheap model either, the run still says the investigation failed', async (t) => {
  t.mock.method(console, 'error', () => {});
  const { chat, asked } = scripted(lost(), lost(), lost(), lost(), lost(), lost());

  const events = await investigateAuto(outage(), noWait(chat));

  const verdict = events.find((e) => e.type === 'verdict');
  assert.equal(asked.length, 6);
  assert.deepEqual([verdict.answer, verdict.escalation, verdict.causes, 'unreached' in verdict],
    [null, 'investigation failed: The investigation hit an unexpected error.', [], false]);
});
