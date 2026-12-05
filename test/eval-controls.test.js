// The controls with nothing (right) to find: their no-AI records recomputed by this app's engine from committed
// telemetry, and the AI script's planning, runs and scorer checked with fakes (it is never run in CI: it costs money).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aiControls, load } from '../eval/score.mjs';
import { re2Docs } from '../eval/re2-docs.mjs';
import { frozenSample } from '../eval/app-path.mjs';
import { AI_SAMPLE, noFaultDocs, noFaultRow, rootHiddenRow } from '../eval/controls-rule.mjs';
import { estimate, keyOf, plan, runControl } from '../eval/controls.mjs';
import { runBudgeted } from '../eval/anthropic-chat.mjs';

const truth = load('re2-truth.jsonl');
const ids = truth.map((r) => r.case_id);
const docs = re2Docs();
const nofault = noFaultDocs();
const data = { docs, nofault, truth: new Map(truth.map((r) => [r.case_id, r.causes])) };
const byId = (rows) => new Map(rows.map((r) => [r.case_id, r]));
const noFaultRecords = byId(load('controls-no-fault.jsonl'));
const hiddenRecords = byId(load('controls-root-hidden.jsonl'));

test('every RE2 test case has a no-fault and a root-hidden record, and the sample\'s no-fault windows are committed', () => {
  assert.deepEqual([...noFaultRecords.keys()], ids);
  assert.deepEqual([...hiddenRecords.keys()], ids);
  assert.deepEqual(Object.keys(nofault), frozenSample(ids, AI_SAMPLE));
});

test('the root-hidden records are what this engine gives on the committed outages, with the cause taken out', async () => {
  for (const { case_id: id, causes } of truth) assert.deepEqual(await rootHiddenRow(id, docs[id], causes), hiddenRecords.get(id), id);
});

test('the no-fault records are what this engine gives on the committed windows', async () => {
  for (const [id, doc] of Object.entries(nofault)) assert.deepEqual(await noFaultRow(id, doc), noFaultRecords.get(id), id);
});

const reply = (calls) => ({ choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: calls } }], usage: { input_tokens: 1, output_tokens: 1 } });
const submitting = (service) => reply([{ id: 's', type: 'function', function: { name: 'submit_ranking', arguments: JSON.stringify({
  causes: [{ service, fault_type: 'unknown', reason: 'test', confidence: 0.9, evidence: ['c0'] }], ticket_note: 'n', customer_update: 'u' }) } }]);

test('a control run makes no call when the alarm does not fire, as the app would not investigate', async () => {
  const quiet = Object.keys(nofault).find((id) => noFaultRecords.get(id).alarm === null);
  let asked = 0;
  const row = await runControl({ control: 'no-fault', id: quiet }, async () => { asked += 1; }, data);
  assert.deepEqual(row, { control: 'no-fault', case_id: quiet, alarm: null });
  assert.equal(asked, 0);
});

test('a control run with the cause hidden investigates, and cannot name the hidden service', async () => {
  const id = Object.keys(nofault).find((i) => hiddenRecords.get(i).alarm !== null);
  const record = hiddenRecords.get(id);
  const row = await runControl({ control: 'root-hidden', id }, async () => submitting(record.rule_top), data);
  assert.equal(row.alarm, record.alarm);
  assert.equal(row.rule_top, record.rule_top);
  assert.equal(row.route[0], 'claude-haiku-5-5');
  assert.ok(!record.hidden.includes(row.answer) && !record.hidden.includes(row.top));
  assert.equal(row.error, undefined);
});

test('a stability run keeps its run number, and a failing model is recorded as an error, not a verdict', async () => {
  const id = frozenSample(ids, 1)[0];
  const row = await runControl({ control: 'stability', id, run: 2 }, async () => { throw Object.assign(new Error('bad request'), { status: 400 }); }, data);
  assert.equal(row.run, 2);
  assert.match(row.error, /error \(400\)/);
  assert.equal(row.answer, undefined);
});

test('the plan: 60 quiet windows, the same 60 outages with the cause hidden, 30 outages three times, taken in turn', () => {
  const todo = plan(ids);
  const count = (c) => todo.filter((t) => t.control === c).length;
  assert.deepEqual([count('no-fault'), count('root-hidden'), count('stability')], [60, 60, 90]);
  assert.equal(new Set(todo.map(keyOf)).size, todo.length);
  assert.deepEqual(todo.slice(0, 3).map((t) => t.control), ['no-fault', 'root-hidden', 'stability']);
  assert.equal(keyOf({ control: 'stability', case_id: 'x', run: 3 }), keyOf({ control: 'stability', id: 'x', run: 3 }));
});

test('the cost estimate counts only the runs whose alarm fires, and the ceiling is every run handed over', async () => {
  const todo = plan(ids).slice(0, 6);
  const e = await estimate(todo, data);
  assert.equal(e.runs + e.skipped, todo.length);
  assert.ok(e.runs > 0 && e.tokens > 0 && e.theirs > 0);
  assert.ok(e.per.haiku < e.per.handed && e.low > 0 && e.low < e.high);
});

test('budgeted runs meter each task on its own and start none that the budget cannot cover', async () => {
  const out = join(mkdtempSync(join(tmpdir(), 'sherlog-controls-')), 'rows.jsonl');
  // 2M input tokens on the cheap model: $0.20 a task
  const client = { messages: { create: async () => ({ content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 2_000_000, output_tokens: 0 }, stop_reason: 'end_turn' }) } };
  const one = async (task, chat) => {
    await chat({ model: 'claude-haiku-5-5', messages: [{ role: 'user', content: 'hi' }], tools: [], max_completion_tokens: 10 });
    return { case_id: task.id };
  };
  const result = await runBudgeted([{ id: 'a' }, { id: 'b' }, { id: 'c' }], one, { budget: 0.6, workers: 1, out, client, log: () => {} });
  assert.deepEqual(result, { finished: 2, spent: 0.4, notStarted: 1 });
  assert.deepEqual(readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l)), [{ case_id: 'a', cost_usd: 0.2 }, { case_id: 'b', cost_usd: 0.2 }]);
});

test('the AI controls report nothing until there are records, then count answers, hand-overs and agreement', () => {
  assert.equal(aiControls(null), null);
  const run = (control, case_id, answer, extra = {}) => ({ control, case_id, alarm: 70, answer, top: answer, ...extra });
  const rows = [
    run('no-fault', 'q1', 'a', { confidence: 0.9 }), run('no-fault', 'q2', null, { confidence: 0.95 }),
    { control: 'no-fault', case_id: 'q3', alarm: null }, run('no-fault', 'q4', null, { error: 'busy' }),
    run('root-hidden', 'h1', 'b', { confidence: 0.84 }), run('root-hidden', 'h2', 'c', { confidence: 0.85 }),
    ...[1, 2, 3].map((n) => run('stability', 's1', 'x', { run: n })),
    ...[1, 2, 3].map((n) => run('stability', 's2', n === 2 ? null : 'y', { run: n, top: 'y' })),
    run('stability', 's3', 'z', { run: 1 }),
  ];
  // "very likely" counts answers said at 0.85 or more (a hand-over at 0.95 is not one); a first suspect is right when it
  // is a true cause (s1's x is, s2's y is not)
  const truth = new Map([['s1', new Set(['x'])], ['s2', new Set(['q'])]]);
  assert.deepEqual(aiControls(rows, truth), {
    noFault: { n: 3, fired: 2, answered: 1, handedOver: 1, veryLikely: 1 },
    rootHidden: { n: 2, fired: 2, answered: 2, handedOver: 0, veryLikely: 1 },
    stability: { cases: 2, sameAnswer: 1, sameTop: 2, rightTop: 1 },
  });
});
