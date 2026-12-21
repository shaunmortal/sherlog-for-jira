import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_ROLLBACKS, canRequestRollback, nextRollbackOf, pickWorkType, rolledBackOf, wrongFirstOf } from '../src/rollback.js';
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

// --- the loop closes itself: what Jira's avi:jira:updated:issue event says about the filed request ------------------
import { incidentInSummary, isDoneStatus, moveId, movedToDone, rollbackRecordKey } from '../src/rollback.js';

const status = (id, key) => ({ id, name: key === 'done' ? 'Done' : 'In Progress', statusCategory: { id: key === 'done' ? 3 : 4, key } });
const WORKING = status('10001', 'indeterminate');
const FINISHED = status('10002', 'done');
/** The event as Atlassian's reference gives it: the changelog's status item holds ids, the statuses come beside it. */
const moved = (from, to, extra = {}) => ({
  eventType: 'avi:jira:updated:issue',
  issue: { id: '10073', key: 'INC-9', fields: { summary: 'Roll back checkout: root cause of INC-4 (Sherlog)', updated: '2026-12-05T10:00:00.000+0000', status: to } },
  changelog: { id: '10154', items: [{ field: 'status', fieldId: 'status', from: from.id, fromString: from.name, to: to.id, toString: to.name }] },
  associatedStatuses: [from, to],
  ...extra,
});

test('a move to a done status is told from any other update, by the status category and never by its name', () => {
  assert.equal(movedToDone(moved(WORKING, FINISHED)), true);
  assert.equal(movedToDone(moved(FINISHED, WORKING)), false); // reopened
  const closed = { ...FINISHED, name: 'Rolled back and closed' }; // a workflow's own name for done
  assert.equal(movedToDone(moved(WORKING, closed)), true);
  const edited = { ...moved(WORKING, FINISHED), changelog: { id: '1', items: [{ field: 'description', fieldId: 'description', from: null, to: null }] } };
  assert.equal(movedToDone(edited), false); // the status did not change
  assert.equal(movedToDone({ issue: { key: 'INC-9' } }), false);
  assert.equal(movedToDone(undefined), false);
  assert.equal(isDoneStatus(FINISHED), true);
  assert.equal(isDoneStatus(undefined), false);
});

test("the new status's category is read wherever the event carries it, and is unknown when it carries none", () => {
  // as a list, wrapped in an object of the same name (the reference shows both shapes), or only on the issue
  assert.equal(movedToDone(moved(WORKING, FINISHED, { associatedStatuses: { associatedStatuses: [WORKING, FINISHED] } })), true);
  assert.equal(movedToDone(moved(WORKING, FINISHED, { associatedStatuses: undefined })), true);
  const bare = moved(WORKING, FINISHED, { associatedStatuses: undefined });
  assert.equal(movedToDone({ ...bare, issue: { key: 'INC-9', fields: {} } }), null); // Jira is asked
  // the issue's own status is believed only when it is the status moved to
  assert.equal(movedToDone({ ...bare, issue: { key: 'INC-9', fields: { status: WORKING } } }), null);
  assert.equal(movedToDone({ ...bare, changelog: { items: [{ field: 'status', to: FINISHED.id }] } }), true); // no fieldId
});

test('one status change is told from its repeat by the changelog id, else the update time, else the status', () => {
  const event = moved(WORKING, FINISHED);
  assert.equal(moveId(event), '10154');
  assert.equal(moveId({ ...event, changelog: { items: event.changelog.items } }), '2026-12-05T10:00:00.000+0000');
  assert.equal(moveId({ changelog: { items: event.changelog.items } }), '10002');
  assert.equal(moveId(undefined), '');
});

test('the way back from a request to its incident: its record, and for an older request the summary Sherlog gave it', () => {
  assert.equal(rollbackRecordKey('INC-9'), 'rollback:INC-9');
  assert.equal(incidentInSummary('Roll back checkout: root cause of INC-4 (Sherlog)'), 'INC-4');
  assert.equal(incidentInSummary('[Demo store] Roll back email: root cause of OPS2-17 (Sherlog)'), 'OPS2-17');
  assert.equal(incidentInSummary('Roll back checkout: root cause of INC-4 (Sherlog) - done by Sam'), null);
  assert.equal(incidentInSummary('Upgrade the database'), null);
  assert.equal(incidentInSummary(undefined), null);
});

test('a request from monitoring says its fix is checked by itself when it is done; one from a file does not', () => {
  const run = { phase: 'done', kind: 'monitoring', verdict: { answer: 'catalog', causes: [{ service: 'catalog', confidence: 0.85, verified: true }] } };
  const said = 'When this request is moved to a done status, Sherlog checks by itself whether the outage stopped, and says so here and on INC-4.';
  assert.ok(JSON.stringify(toRollbackAdf(run, { key: 'INC-4', summary: 'Errors' })).includes(said));
  assert.ok(!JSON.stringify(toRollbackAdf({ ...run, kind: 'upload' }, { key: 'INC-4', summary: 'Errors' })).includes('checks by itself'));
});

test('a request declined or cancelled is in a done status too, but was not carried out: its fix is not checked', () => {
  const declined = { ...status('10003', 'done'), name: 'Declined' };
  assert.equal(movedToDone(moved(WORKING, declined)), false);
  assert.equal(isDoneStatus(declined), false);
  assert.equal(isDoneStatus({ ...FINISHED, name: 'Canceled' }), false);
  // plainly Done, with the resolution set in the same update saying it will not be done
  const wontDo = moved(WORKING, FINISHED);
  wontDo.changelog.items.push({ field: 'resolution', fieldId: 'resolution', from: null, fromString: null, to: '10001', toString: "Won't Do" });
  assert.equal(movedToDone(wontDo), false);
  const resolved = moved(WORKING, FINISHED);
  resolved.changelog.items.push({ field: 'resolution', fieldId: 'resolution', from: null, fromString: null, to: '10000', toString: 'Done' });
  assert.equal(movedToDone(resolved), true);
  // an item with no label of its own is not read as one (every object has a toString)
  assert.equal(movedToDone({ ...moved(WORKING, FINISHED), changelog: { id: '1', items: [{ field: 'status', fieldId: 'status', to: FINISHED.id }] } }), true);
});

test("a name that says the work was not carried out, in any case and spelling; any other name, or none, does not", async () => {
  const { notCarriedOut } = await import('../src/rollback.js');
  for (const name of ['Cancel', 'Cancelled', 'CANCELED', 'Declined', 'Decline', 'Rejected', "Won't Do", 'WON’T FIX', 'wont fix', 'Duplicate',
    'Close as duplicate', 'Abandoned', 'Withdrawn', 'Withdraw request']) assert.equal(notCarriedOut(name), true, name);
  for (const name of ['Done', 'Resolved', 'Close', 'Closed', 'Completed', 'Mitigated', 'Fixed', '', undefined, null]) assert.equal(notCarriedOut(name), false, String(name));
});

test('the next rollback is the service a failed fix check pointed at: once per service, three requests at most', () => {
  const next = { back: false, next: 'ledger', explains: 2, of: 2 };
  const failed = { phase: 'done', kind: 'monitoring', verdict: { answer: 'payment' }, rollbackKey: 'INC-5',
    fixCheck: { cleared: false, service: 'payment', next } };
  assert.equal(rolledBackOf(failed), 'payment');
  assert.equal(rolledBackOf({ ...failed, rollbackOf: 'ledger' }), 'ledger');
  assert.equal(rolledBackOf(null), null);
  assert.equal(nextRollbackOf(failed), 'ledger');
  assert.equal(nextRollbackOf({ ...failed, kind: 'upload' }), 'ledger'); // checked from the files of the 10 minutes after
  assert.equal(nextRollbackOf({ ...failed, fixCheck: { cleared: true, service: 'payment' } }), null); // the outage stopped
  assert.equal(nextRollbackOf({ ...failed, fixCheck: { cleared: false, partly: true, next } }), null); // symptoms stopped: it points nowhere
  assert.equal(nextRollbackOf({ ...failed, fixCheck: { cleared: false, next: { back: false, next: null } } }), null); // nowhere to look
  assert.equal(nextRollbackOf({ ...failed, fixCheck: { cleared: false } }), null);
  assert.equal(nextRollbackOf({ ...failed, fixCheck: undefined }), null); // not checked yet
  assert.equal(nextRollbackOf({ ...failed, rollbackKey: undefined }), null);
  assert.equal(nextRollbackOf({ ...failed, phase: 'investigating' }), null);
  assert.equal(nextRollbackOf({ ...failed, kind: 'drill' }), null); // the lab's own rollback, nothing of the team's
  assert.equal(nextRollbackOf(null), null);
  // never back to a service already rolled back for this incident
  assert.equal(nextRollbackOf({ ...failed, rollbackOf: 'ledger', tried: [{ service: 'payment', rollbackKey: 'INC-5' }],
    fixCheck: { cleared: false, service: 'ledger', next: { back: false, next: 'payment' } } }), null);
  assert.equal(nextRollbackOf({ ...failed, fixCheck: { cleared: false, next: { back: true, next: 'payment' } } }), null);
  // the second request can be followed by a third, and that is the last
  const second = { ...failed, rollbackKey: 'INC-6', rollbackOf: 'ledger', tried: [{ service: 'payment', rollbackKey: 'INC-5' }],
    fixCheck: { cleared: false, service: 'ledger', next: { back: false, next: 'db' } } };
  assert.equal(nextRollbackOf(second), 'db');
  assert.equal(MAX_ROLLBACKS, 3);
  assert.equal(nextRollbackOf({ ...second, rollbackOf: 'db', tried: [...second.tried, { service: 'ledger', rollbackKey: 'INC-6' }],
    fixCheck: { cleared: false, service: 'db', next: { back: false, next: 'queue' } } }), null);
});

test('a wrong service can be rolled back first on purpose only on a demo incident, before any request, when the outage reached another service', () => {
  const demo = { phase: 'done', kind: 'monitoring', demo: true,
    verdict: { answer: 'email', blast: { abnormal: ['email', 'checkout', 'web'], explained: ['email', 'checkout', 'web'] } } };
  assert.equal(wrongFirstOf(demo), 'checkout'); // the first other service the answer explains
  assert.equal(wrongFirstOf({ ...demo, demo: false }), null);
  assert.equal(wrongFirstOf({ ...demo, kind: 'upload' }), null);
  assert.equal(wrongFirstOf({ ...demo, rollbackKey: 'OPS-3' }), null);
  assert.equal(wrongFirstOf({ ...demo, phase: 'investigating' }), null);
  assert.equal(wrongFirstOf({ ...demo, verdict: { answer: 'email', blast: { abnormal: ['email'], explained: ['email'] } } }), null);
  assert.equal(wrongFirstOf({ ...demo, verdict: { answer: 'email' } }), null);
  assert.equal(wrongFirstOf(null), null);
});

test('the way back from a next request, and from a demo wrong one, is read from the summary Sherlog gave it too', () => {
  assert.equal(incidentInSummary('Roll back ledger: next suspect for INC-4 (Sherlog)'), 'INC-4');
  assert.equal(incidentInSummary('[Demo store] Roll back checkout: wrong on purpose, demo for OPS-12 (Sherlog)'), 'OPS-12');
  assert.equal(incidentInSummary('Roll back ledger: next suspect of INC-4 (Sherlog)'), null);
  assert.equal(incidentInSummary('Roll back ledger: next suspect for INC-4'), null);
});

test('a next request says which rollback did not stop the outage and what it showed, and claims none of the first answer\'s evidence', () => {
  const run = { phase: 'done', kind: 'monitoring', verdict: { answer: 'payment', why_not: { ledger: 'it only stores what payment sends' },
    causes: [{ service: 'payment', confidence: 0.85, reason: 'Errors started in payment.', verified: true, evidence: ['c1'], verify_note: 'c1 shows payment abnormal' }] } };
  const tried = [{ service: 'payment', rollbackKey: 'INC-5', next: { back: false, next: 'ledger', explains: 2, of: 2 } }];
  const expected = [{ service: 'payment', metric: 'error_rate', healthy: 0.002, now: 0.31, limit: 0.0091 }];
  const words = JSON.stringify(toRollbackAdf(run, { key: 'INC-4', summary: 'Errors across the shop' }, null, expected, { service: 'ledger', tried, wrongFirst: false }));
  assert.ok(words.includes('A rollback for INC-4 (Errors across the shop) did not stop the outage, and its fix check said to look next at '), words);
  assert.ok(words.includes('Plain code read what was still abnormal: no AI was asked, and this is where to look next, not a second verdict.'));
  assert.ok(words.includes('Rolled back before, and the outage went on'));
  assert.ok(words.includes(" (INC-5). What the rollback showed: payment is still abnormal, and so is ledger, which it calls: payment's trouble may come from ledger. Look next at ledger: it accounts for 2 of the 2 services still abnormal."));
  assert.ok(words.includes('written before the first rollback, and it still stands. This reading is abnormal in the incident and must come back under its limit'));
  assert.ok(words.includes('(in the incident 31%, about 0.2% when healthy)'), words);
  assert.ok(!words.includes('Errors started in payment.') && !words.includes('Ruled out') && !words.includes('How sure'));
  assert.ok(words.includes('Confirm with the team that owns ') && words.includes('"text":"ledger"'));
  // on a demo incident, a wrong service rolled back first on purpose says so
  const wrong = JSON.stringify(toRollbackAdf({ ...run, demo: true }, { key: 'INC-4', summary: 'Errors' }, null, expected, { service: 'ledger', tried: [], wrongFirst: true }));
  assert.ok(wrong.includes('This request rolls back ledger first on purpose, on the demo store, to show what Sherlog says when a rollback does not stop the outage.'));
  assert.ok(wrong.includes('written now, before the rollback. This reading is abnormal now'));
  assert.ok(!wrong.includes('Rolled back before'));
  // back to the root cause after a wrong one: the answer's own request, with the rollback before it listed
  const back = JSON.stringify(toRollbackAdf(run, { key: 'INC-4', summary: 'Errors' }, null, expected,
    { service: 'payment', tried: [{ service: 'ledger', rollbackKey: 'INC-5' }], wrongFirst: false }));
  assert.ok(back.includes('Errors started in payment.') && back.includes('Ruled out') && back.includes('Rolled back before, and the outage went on') && back.includes(' (INC-5).'));
});
