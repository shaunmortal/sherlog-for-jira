import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toAdf, toText, whyNot, headline, title, toPirAdf, fixLine } from '../src/report.js';

const DONE = {
  kind: 'drill', phase: 'done', service: 'payments', fault: 'latency',
  verdict: { answer: 'payments', why_not: { orders: 'it calls payments' }, ticket_note: 'Rolled back payments.',
    customer_update: 'Checkout was slow.', update_flags: ['names a system: "the payments service"'],
    blast: { abnormal: ['payments', 'orders'], explained: ['payments', 'orders'] },
    causes: [{ service: 'payments', confidence: 0.9, reason: 'Latency jumped first.', verified: true }] },
  rollback: { service: 'payments', proves: true, stillAlarming: [] },
  truth: { root: 'payments', fault: 'latency', decoy: null, aiRight: true },
};

function texts(node, out = []) {
  if (node.type === 'text') out.push(node.text);
  for (const child of node.content || []) texts(child, out);
  return out;
}

test('the comment is valid ADF with no empty text and every part of the verdict', () => {
  const doc = toAdf(DONE);
  assert.equal(doc.type, 'doc');
  const all = texts(doc);
  assert.ok(all.every((t) => t.length > 0));
  const body = all.join('');
  for (const part of ['Root cause: payments', 'the outage stopped', 'it calls payments', 'Ticket note (draft)', 'Check before sending']) {
    assert.ok(body.includes(part), part);
  }
});

test("an automatic run on a new incident says where its start came from, in the comment and to Rovo", () => {
  const run = { ...DONE, kind: 'monitoring', rollback: null, truth: null,
    onset: { source: 'alert', alert: 'HighLatency', at: Date.parse('2026-12-05T14:02:00Z') / 1000, guard: 0 } };
  const said = 'Start taken from your alert HighLatency, active since 14:02 UTC.';
  assert.ok(texts(toAdf(run)).includes(said));
  assert.ok(toText(run).includes(said));
  assert.ok(!texts(toAdf(DONE)).some((t) => t.startsWith('Start taken')));
});

test('a hand-over says so and names the first suspect', () => {
  const handed = { ...DONE, verdict: { ...DONE.verdict, answer: null, escalation: 'confidence 70% is below 80%' } };
  assert.match(headline(handed), /Handed to a person: confidence 70% is below 80%\. First suspect: payments \(very likely: suspects this sure were right 165 times in 167 on 252 real outages \(the model said 90%\)\)/);
  assert.ok(texts(toAdf(handed)).join('').includes('Handed to a person'));
});

test('Rovo gets text, and why-not answers from the run', () => {
  assert.match(toText(DONE), /Root cause: payments/);
  assert.match(toText(undefined), /has not investigated/);
  assert.match(toText({ phase: 'investigating' }), /still working/);
  assert.equal(whyNot(DONE, 'Orders'), 'Why not orders: it calls payments');
  assert.match(whyNot(DONE, 'payments'), /is Sherlog's answer/);
  assert.match(whyNot(DONE, 'ledger'), /not among Sherlog's suspects/);
});

test('the post-incident review carries the evidence, the proof and action items', async () => {
  const { toPirAdf } = await import('../src/report.js');
  const done = { ...DONE, verdict: { ...DONE.verdict, ticket_note: 'Rolled back payments. Next step: profile payments.' } };
  const doc = toPirAdf(done, { key: 'INC-1', summary: 'Checkout is slow' });
  const all = texts(doc);
  assert.ok(all.every((t) => t.length > 0));
  const body = all.join(' ');
  for (const part of ['INC-1 · Checkout is slow', 'Root cause: payments', 'the outage stopped', 'it calls payments',
    'profile payments.', 'Customer communication (draft)']) {
    assert.ok(body.includes(part), part);
  }
});

test('each kind of run has its own title', () => {
  assert.match(title({ kind: 'sample' }), /sample outage/);
  assert.match(title({ kind: 'upload' }), /attached telemetry/);
  assert.match(title({ kind: 'drill', service: 'payments', fault: 'latency' }), /payments broken with latency/);
});

test('the review carries the evidence trail: each read-only call, and the code check of each citation', () => {
  const run = { ...DONE, trail: [{ id: 'c2', call: 'get_metric(payments, latency_ms)', saw: 'now 401 ms' }],
    verdict: { ...DONE.verdict, causes: [{ ...DONE.verdict.causes[0], evidence: ['c2'], verify_note: 'c2 shows payments abnormal' }] } };
  const words = texts(toPirAdf(run, { key: 'INC-1', summary: 'Checkout slow' })).join('');
  assert.match(words, /Evidence trail/);
  assert.match(words, /c2 get_metric\(payments, latency_ms\): now 401 ms/);
  assert.match(words, /✓ payments cites c2: c2 shows payments abnormal/);
});

test('what the fix check found reads plainly, for a team store and for the demo replay', () => {
  assert.equal(fixLine(null), null);
  assert.match(fixLine({ cleared: true, service: 'checkout', method: 'monitoring' }), /rolled back checkout.*every reading is back/);
  assert.match(fixLine({ cleared: false, service: 'cart', method: 'monitoring', stillAbnormal: ['cache latency_ms'] }), /still abnormal: cache latency_ms/);
  assert.match(fixLine({ cleared: true, service: 'db', method: 'replay' }), /demo.*replayed.*stopped/i);
  assert.match(toText({ phase: 'done', kind: 'monitoring', verdict: { answer: 'db', causes: [] },
    fixCheck: { cleared: true, service: 'db', method: 'replay' } }), /stopped/);
});

test('the report says where the investigation ran: inside Atlassian for the team\'s telemetry, the lab for a drill', () => {
  const done = (kind) => JSON.stringify(toAdf({ phase: 'done', kind, verdict: { answer: 'cache', causes: [] } }));
  for (const kind of ['upload', 'sample', 'monitoring']) assert.match(done(kind), /inside Atlassian on Atlassian-hosted Claude/);
  assert.match(done('drill'), /in Sherlog's lab/);
});

test('how sure is said in words, with what that level has meant on real outages, and no "1 of the 1"', () => {
  const sure = (c) => headline({ ...DONE, verdict: { ...DONE.verdict, causes: [{ ...DONE.verdict.causes[0], confidence: c }] } });
  assert.match(sure(0.85), /Root cause: payments · very likely · citations checked by code/);
  assert.match(sure(0.84), /· likely ·/);
  const one = { ...DONE, verdict: { ...DONE.verdict, blast: { abnormal: ['payments'], explained: ['payments'] } } };
  assert.match(headline(one), /explains the 1 abnormal service$/);
  const all = { ...DONE, verdict: { ...DONE.verdict, blast: { abnormal: ['payments', 'orders'], explained: ['payments', 'orders'] } } };
  assert.match(headline(all), /explains all 2 abnormal services$/);
  assert.ok(texts(toAdf(DONE)).join('').includes('How sure: '));
});

test('a fix check that ran by itself says so first, naming the request whose resolution started it', () => {
  const found = { cleared: true, service: 'checkout', method: 'monitoring' };
  assert.equal(fixLine({ ...found, auto: 'INC-7' }),
    'Checked by itself when INC-7 was resolved. After the team rolled back checkout, every reading is back to its healthy baseline: the fix worked.');
  assert.ok(!fixLine(found).includes('by itself')); // the button's own check reads as before
  assert.match(fixLine({ cleared: false, service: 'db', method: 'replay', auto: 'OPS-2' }), /^Checked by itself when OPS-2 was resolved\. Demo store:/);
  const run = { kind: 'monitoring', phase: 'done', verdict: { answer: 'checkout', causes: [] }, fixCheck: { ...found, auto: 'INC-7' } };
  assert.ok(toText(run).includes('Checked by itself when INC-7 was resolved.')); // Rovo hears it too
});

test('a verdict from monitoring says its calibration was measured on runs that read logs, which monitoring does not', () => {
  const fromStore = { ...DONE, kind: 'monitoring' };
  const howSure = texts(toAdf(fromStore)).join('');
  assert.match(howSure, /right 165 times in 167 on 252 real outages, read with their logs \(from your monitoring Sherlog reads metrics only\)/);
  assert.doesNotMatch(texts(toAdf({ ...DONE, kind: 'upload' })).join(''), /metrics only/);
});
