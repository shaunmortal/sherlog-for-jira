import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canRequestRollback, pickWorkType } from '../src/rollback.js';
import { toRollbackAdf } from '../src/report.js';

const types = (...names) => names.map((name, i) => ({ id: String(i + 1), name, subtask: name === 'Sub-task' }));

test('a rollback request is a Change where the project has one, else a Task, else any work item; never a sub-task', () => {
  assert.equal(pickWorkType(types('[System] Incident', '[System] Change', 'Task')).name, '[System] Change');
  assert.equal(pickWorkType(types('Bug', 'Task', 'Sub-task')).name, 'Task');
  assert.equal(pickWorkType(types('Sub-task', 'Story')).name, 'Story');
  assert.equal(pickWorkType(types('Sub-task')), null);
  assert.equal(pickWorkType(types('Change'), { skipChange: true }), null);
});

test('only a verified answer from telemetry can be proposed for a rollback, once', () => {
  const done = { phase: 'done', kind: 'monitoring', verdict: { answer: 'catalog' } };
  assert.equal(canRequestRollback(done), true);
  assert.equal(canRequestRollback({ ...done, verdict: { answer: null } }), false); // handed to a person
  assert.equal(canRequestRollback({ ...done, kind: 'drill' }), false); // the lab already rolled it back for real
  assert.equal(canRequestRollback({ ...done, kind: 'sample' }), false); // a recorded shop: nothing of theirs
  assert.equal(canRequestRollback({ ...done, rollbackKey: 'INC-9' }), false);
  assert.equal(canRequestRollback({ ...done, phase: 'investigating' }), false);
});

test('the request says what to roll back, why, what was ruled out, and that Sherlog changed nothing', () => {
  const run = { phase: 'done', kind: 'monitoring', verdict: { answer: 'catalog', why_not: { frontend: 'it calls catalog' },
    causes: [{ service: 'catalog', confidence: 0.85, reason: 'Errors started in catalog.', verified: true,
      evidence: ['c1'], verify_note: 'c1 shows catalog abnormal' }] } };
  const words = JSON.stringify(toRollbackAdf(run, { key: 'INC-4', summary: 'Errors across the shop' }));
  for (const part of ['INC-4', 'catalog', '85%', 'c1 shows catalog abnormal', 'frontend', 'it calls catalog', 'changed nothing']) {
    assert.ok(words.includes(part), part);
  }
});
