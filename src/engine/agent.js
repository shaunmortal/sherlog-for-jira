// The investigating agent, ported from the engine of record (investigate.py's loop and auto route), talking to
// Atlassian-hosted Claude through Forge LLMs: telemetry and logs never leave Atlassian. `chat` is @forge/llm's chat
// (a fake in tests). The events are the ones the Sherlog server's jobs produce, so the rest of the app reads them
// unchanged; the last is always a verdict.
import { alertText, buildVerdict, runTool, systemPrompt, toolsFor, MAX_TOOL_ROUNDS } from './tools.js';
import { report } from './shield.js';
import { blastRadius, handoffReason, spread, updateFlags, whyNot } from './checks.js';
import { pyRepr } from './pynum.js';
import { SherlogError } from '../sherlog.js';

export const CHEAP = 'claude-haiku-5-5';
export const STRONG = 'claude-opus-5-5';

/** Which Claude each step uses, from Forge LLMs' list of models: the pinned one while it is listed; once Atlassian
    retires it, the newest active model of its class, then of Sonnet's. Unread (null), the pinned ones: a model that
    is gone then fails with its own error. */
export function modelsFrom(listed) {
  const models = listed?.models ?? [];
  // ponytail: name order as age order (claude-opus-5 < claude-opus-5-5); a two-digit version would sort wrong
  const newest = (cls) => models.filter((m) => m.status === 'active' && m.class === cls).map((m) => m.model).sort().at(-1);
  const pick = (pinned, cls) => (models.some((m) => m.model === pinned) ? pinned : newest(cls) ?? newest('sonnet') ?? pinned);
  return { cheap: pick(CHEAP, 'haiku'), strong: pick(STRONG, 'opus') };
}
const MAX_TOKENS = 16000;
const TRANSIENT = new Set([408, 425, 429, 500, 502, 503, 504, 529]); // busy or briefly down: worth another try
const RETRIES = 2;
const BACKOFF_MS = 2000;
const FAILED = 'investigation failed: '; // a run with no verdict: the escalation says so, and why
/** Why the cheap model's verdict went to a person: the strong model, asked to check it, could not be reached. */
const UNREACHED = 'the stronger model could not be reached, so a person decides';

/** Atlassian's Claude stayed busy or down through the retries: the run waits and tries again later. Never a verdict. */
export class LlmUnavailable extends SherlogError {}

const toolEvent = (c) => ({ type: 'tool', id: c.id, name: c.name, args: c.args, text: c.text, error: c.error });
const textOf = (content) => (typeof content === 'string' ? content : (content || []).filter((p) => p?.type === 'text').map((p) => p.text).join(''));

/** A tool call's arguments: Forge sends them as a JSON string. Anything unparseable stays as it came, and the tool
    then answers that arguments must be an object. */
function argsOf(raw) {
  if (typeof raw !== 'string') return raw ?? {};
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

const isDict = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

async function agentLoop(inc, chat, model, emit) {
  const schemas = toolsFor(inc);
  const offered = new Set(schemas.map((t) => t.name));
  const tools = schemas.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } }));
  const first = runTool(inc, 'top_anomalies', {}, 'c0');
  let calls = { c0: first };
  emit(toolEvent(first));
  let messages = [{ role: 'system', content: systemPrompt(inc) }, { role: 'user', content: alertText(inc, first) }];
  let usage = { input_tokens: 0, output_tokens: 0, model_calls: 0 };

  for (let round = 0; round < MAX_TOOL_ROUNDS + 2; round += 1) {
    const response = await chat({ model, messages, tools, max_completion_tokens: MAX_TOKENS });
    usage = {
      input_tokens: usage.input_tokens + (response.usage?.input_tokens ?? 0),
      output_tokens: usage.output_tokens + (response.usage?.output_tokens ?? 0),
      model_calls: usage.model_calls + 1,
    };
    const choice = response.choices?.[0] ?? {};
    if (choice.finish_reason === 'refusal') {
      emit({ type: 'error', message: 'The model declined to continue this investigation.' });
      break;
    }
    const message = choice.message ?? {};
    const uses = message.tool_calls ?? [];
    messages = [...messages, { role: 'assistant', content: textOf(message.content), ...(uses.length ? { tool_calls: uses } : {}) }];

    const submission = uses.find((u) => u.function?.name === 'submit_ranking');
    if (submission) {
      const raw = argsOf(submission.function.arguments);
      return emit({ ...buildVerdict(isDict(raw) ? raw : {}, calls), usage, model });
    }
    if (!uses.length) {
      messages = [...messages, { role: 'user', content: 'Call submit_ranking now with your best ranking.' }];
      continue;
    }
    for (const use of uses) {
      const id = `c${Object.keys(calls).length}`;
      const name = use.function?.name;
      const call = offered.has(name) ? runTool(inc, name, argsOf(use.function?.arguments), id)
        : { id, name, args: {}, text: `[${id}] error: tool ${pyRepr(name)} is not available`, shows: [], error: true };
      calls = { ...calls, [id]: call };
      emit(toolEvent(call));
      messages = [...messages, { role: 'tool', tool_call_id: use.id, content: call.text }];
    }
    if (round >= MAX_TOOL_ROUNDS - 1) messages = [...messages, { role: 'user', content: 'Tool budget used up: call submit_ranking now.' }];
  }
  return emit({ ...buildVerdict({}, calls), usage, model });
}

/** A failure as a person can act on it, never a stack trace. */
function failureMessage(err) {
  const status = err?.status;
  if (status === 429) return "Atlassian's Claude rate limit was reached; try again in a minute.";
  if (status === 401 || status === 403) return "This app may not use Atlassian's Claude models right now.";
  if (status) return `Atlassian's Claude answered with an error (${status}).`;
  return 'The investigation hit an unexpected error.';
}

/** `chat`, retried with full jitter while Atlassian's Claude is busy or briefly down (still so, LlmUnavailable), or
    while the call is lost on the way with no status, as a dropped connection is (still so, that failure as it came:
    investigate makes it a hand-over). Any other error status is passed on at once. */
export function patient(chat, sleep, random = Math.random) {
  return async (request) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await chat(request);
      } catch (err) {
        const lost = typeof err?.status !== 'number';
        if (!lost && !TRANSIENT.has(err.status)) throw err;
        if (attempt >= RETRIES) throw lost ? err : new LlmUnavailable(failureMessage(err));
        await sleep(Math.round(random() * BACKOFF_MS * 2 ** attempt));
      }
    }
  };
}

/** One model's investigation; the last event emitted is its verdict. A run that cannot go on (Atlassian's Claude
    unavailable or refusing, the run's deadline) throws instead: a failure is never posted as a verdict. */
export async function investigate(inc, chat, model, emit) {
  if (inc.alarm === null) {
    emit({ type: 'error', message: 'No alarm fired, so there is nothing to investigate.' });
    return emit(buildVerdict({}, {}));
  }
  try {
    return await agentLoop(inc, chat, model, emit);
  } catch (err) {
    if (err instanceof SherlogError) throw err;
    if (typeof err?.status === 'number') throw new SherlogError(failureMessage(err));
    // the last line of defence against a bug in the tools' data: the events end with a hand-over, not a crash
    console.error('sherlog investigation failed', model, err?.status ?? '', err?.message ?? err);
    const message = failureMessage(err);
    emit({ type: 'error', message });
    return emit({ ...buildVerdict({}, {}), escalation: `${FAILED}${message}` });
  }
}

const failed = (verdict) => verdict.escalation?.startsWith(FAILED);

/** Cheapest model first; only when its answer does not stand does the strongest take over, afresh. Returns every
    event in order, the final verdict carrying the checks the server adds: update flags, blast radius, why not.
    `onEvent` sees each event as it is emitted, so a run can save its progress while it goes. When the strong model's
    run fails after the cheap one gave a verdict (its calls lost through patient's retries), that verdict goes to a
    person, its suspects and checked evidence kept, never its answer on its own: `unreached` names the model. Only
    with no verdict at all does the run say the investigation failed. The engine of record's auto route has no such
    branch; parity holds, as it compares the tools, checks, verdicts and hand-over rule, and no replayed run fails.
    `review` sees the finished verdict before those checks and may hand it to a person (the app's higher bar on a site,
    src/careful.js); the engine of record has no such step, and with none given the verdict is as the route left it.
    @param {(event: object) => void} [onEvent]
    @param {{ cheap: string, strong: string }} [models] modelsFrom's choice
    @param {(verdict: any) => any} [review] */
export async function investigateAuto(inc, chat, onEvent = () => {}, models = { cheap: CHEAP, strong: STRONG }, review = (v) => v) {
  const { cheap, strong } = models;
  const events = [];
  const emit = (event) => {
    events.push(event);
    onEvent(event);
    return event;
  };
  const pass = (e) => (e.type === 'verdict' ? e : emit(e)); // only the final verdict is emitted, enriched
  const first = await investigate(inc, chat, cheap, pass);
  const doubt = handoffReason(inc, first);
  let verdict;
  if (doubt === null) {
    verdict = { ...first, route: [cheap] };
  } else {
    emit({ type: 'handoff', from: cheap, to: strong, reason: doubt, usage: first.usage });
    const second = await investigate(inc, chat, strong, pass);
    verdict = failed(second) && !failed(first)
      ? { ...first, answer: null, escalation: UNREACHED, route: [cheap, strong], unreached: strong }
      : { ...second, route: [cheap, strong], first_usage: first.usage };
  }
  verdict = review(verdict);
  // log lines written to steer the investigation, taken out before it began (shield.js)
  const checked = { update_flags: updateFlags(verdict.customer_update, inc.services), tampering: report(inc.logs) };
  if (verdict.answer) {
    const blast = blastRadius(inc, verdict.answer);
    Object.assign(checked, { blast, why_not: whyNot(inc, verdict.answer, verdict.causes), spread: spread(inc, verdict.answer, blast.explained) });
  }
  emit({ ...verdict, ...checked });
  emit({ type: 'agent_end' });
  return events;
}
