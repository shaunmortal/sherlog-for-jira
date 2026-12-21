// The logs a run from monitoring reads, against the engine of record's own documents, with no model: each RE2
// outage's lines served by a fake Loki (lokiOf) and read as a run reads them (src/run.js withLogs, src/loki.js), on all
// 252, then on the frozen sample of 60 the app path is measured on (eval/app-path.mjs frozenSample, 20 per system).
// The engine's documents hold 7 metrics and the app reads 4, so the app's alarm, and so its cut-off, can differ from
// the engine's: in 10 of the 60.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDoc } from '../src/engine/incident.js';
import { runTool } from '../src/engine/tools.js';
import { CHEAP, STRONG, patient } from '../src/engine/agent.js';
import { appDocument, appIncident, failedRun, frozenSample, investigateApp, logsChange, setAsideFailed } from '../eval/app-path.mjs';
import { re2Docs } from '../eval/re2-docs.mjs';
import { load } from '../eval/score.mjs';

const docs = re2Docs();
const truth = load('re2-truth.jsonl');
const ids = frozenSample(truth.map((r) => r.case_id), 20);
const readAll = await Promise.all(Object.keys(docs).map(async (id) => ({ id, bare: await appDocument(docs[id]), withLogs: await appDocument(docs[id], true, true) })));
const read = readAll.filter((r) => ids.includes(r.id));

test("on each of the 252 outages, the app's document holds the engine document's own lines up to its cut-off, and is otherwise the same: no cap is reached", () => {
  const most = { service: 0, all: 0 };
  for (const { id, bare, withLogs } of readAll) {
    const { now } = readDoc(structuredClone(bare));
    assert.deepEqual(withLogs, { ...bare, logs: docs[id].logs.filter((l) => l.tick <= now) }, id);
    const per = Object.values(Object.groupBy(withLogs.logs, (l) => l.service)).map((lines) => lines.length);
    most.service = Math.max(most.service, ...per);
    most.all = Math.max(most.all, withLogs.logs.length);
  }
  assert.deepEqual(most, { service: 373, all: 612 }); // under PER_SERVICE_LINES and MAX_LINES (src/loki.js)
  assert.equal(read.reduce((n, r) => n + r.withLogs.logs.length, 0), 7480); // on the 60, in 25 of them
  assert.equal(read.filter((r) => r.withLogs.logs.length).length, 25);
});

test("Claude's logs tool reads the same on every service the app reads as on the engine document's lines, and as the engine's own where the alarms agree", () => {
  let agree = 0;
  for (const { id, bare, withLogs } of read) {
    const app = readDoc(withLogs);
    const all = readDoc({ ...bare, logs: docs[id].logs }); // every line the engine's document holds, after the cut-off too
    const engine = readDoc(structuredClone(docs[id]));
    // on each service the app reads: the engine's documents also hold a few with none of the four metrics
    const logsOf = (inc) => app.services.map((service) => runTool(inc, 'get_logs', { service }, 'c1').text);
    assert.deepEqual(logsOf(app), logsOf(all), id);
    if (engine.now === app.now) {
      agree += 1;
      assert.deepEqual(logsOf(app), logsOf(engine), id);
    }
  }
  assert.equal(agree, 50);
});

test('reading the logs moves nothing decided without AI on the 252 outages; a logs call holds warnings to the healthy minutes, and so shows far fewer services that are no cause', async () => {
  const causes = new Map(truth.map((r) => [r.case_id, r.causes]));
  const rows = await logsChange(Object.keys(docs), (id) => docs[id], (id) => causes.get(id));
  const count = (list, key) => list.filter((r) => r[key]).length;
  const sum = (list, key) => list.reduce((n, r) => n + r[key], 0);
  assert.deepEqual(rows.filter((r) => r.moved), []);
  // a true cause wrote warnings in 28; a logs call showed it abnormal in 24 under the rule of the recordings' day,
  // and shows it in the 7 where it warned more than twice as often as in its healthy minutes
  assert.deepEqual([count(rows, 'causeWrote'), count(rows, 'causeShownThen'), count(rows, 'causeShown')], [28, 24, 7]);
  // and a service that is no cause: 189 of them over 99 outages then, by their everyday warnings; 29 over 20 now
  assert.deepEqual({ then: [sum(rows, 'othersShownThen'), count(rows, 'othersShownThen')], now: [sum(rows, 'othersShown'), count(rows, 'othersShown')] },
    { then: [189, 99], now: [29, 20] });
  const sample = rows.filter((r) => ids.includes(r.id));
  assert.deepEqual([count(sample, 'causeWrote'), count(sample, 'causeShownThen'), count(sample, 'causeShown')], [8, 7, 2]);
  assert.deepEqual([sum(rows, 'lines'), sum(sample, 'lines')], [30867, 7480]);
});

test('a run that failed with no answer is set aside to run again, never scored as a verdict', () => {
  const answered = { case_id: 'a', top: 'x', answer: 'x', escalation: null };
  const handed = { case_id: 'b', top: 'y', answer: null, escalation: 'confidence 60% is below 80%' };
  const lost = { case_id: 'c', top: null, answer: null, escalation: 'investigation failed: The investigation hit an unexpected error.' };
  const crashed = { case_id: 'd', error: 'no such file' };
  assert.deepEqual([answered, handed, lost, crashed].map(failedRun), [false, false, true, true]);
  assert.deepEqual(setAsideFailed([answered, lost, handed, crashed]), { kept: [answered, handed], failed: [lost, crashed] });
});

test('a run whose strong model could not be reached is a hand-over, kept and scored; with no verdict at all it still failed', async (t) => {
  t.mock.method(console, 'error', () => {});
  const inc = await appIncident(docs[ids[0]]);
  const unsure = { choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: [{ id: 's', type: 'function',
    function: { name: 'submit_ranking', arguments: JSON.stringify({ causes: [{ service: inc.services[0], fault_type: 'unknown', reason: 'r',
      confidence: 0.5, evidence: ['c0'] }], ticket_note: 'n', customer_update: 'u' }) } }] } }], usage: { input_tokens: 1, output_tokens: 1 } };
  const lost = async () => { throw new TypeError('fetch failed'); };
  const noWait = (chat) => patient(chat, async () => {}, () => 0);
  const handed = await investigateApp(inc, noWait(async (req) => (req.model === CHEAP ? unsure : lost())));
  assert.deepEqual([handed.answer, handed.escalation, handed.route, handed.confidence],
    [null, 'the stronger model could not be reached, so a person decides', [CHEAP, STRONG], 0.5]);
  assert.equal(failedRun(handed), false);
  assert.deepEqual(setAsideFailed([handed]).kept, [handed]);
  const failed = await investigateApp(inc, noWait(lost));
  assert.match(failed.escalation, /^investigation failed: /);
  assert.equal(failedRun(failed), true);
});

test('the committed records of the app path hold answers and hand-overs only: failed runs are kept apart and ran again', () => {
  for (const name of ['re2-app-path.jsonl', 're2-app-path-logs.jsonl']) {
    assert.deepEqual(load(name).filter(failedRun).map((r) => r.case_id), [], name);
  }
});
