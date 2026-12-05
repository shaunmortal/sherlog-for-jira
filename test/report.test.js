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
  // the root cause is a finding, in an info panel; green is kept for the rollback that stopped the outage
  assert.deepEqual(doc.content.filter((n) => n.type === 'panel').map((n) => [n.attrs.panelType, texts(n)[0]]),
    [['info', 'Root cause: '], ['success', 'Proof by rollback. ']]);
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

test('a hand-over says why in plain words, and which suspect to look at first, how sure and what that has meant', () => {
  const handed = { ...DONE, verdict: { ...DONE.verdict, answer: null, escalation: 'confidence 70% is below 80%',
    causes: [{ ...DONE.verdict.causes[0], confidence: 0.7 }] } };
  const said = 'Handed to a person: the model was under 80% sure, so Sherlog names no cause. Look at payments first: unsure '
    + '(the model said 70%). When Sherlog was this sure, it was right 24 times in 38 (on 252 real outages).';
  assert.equal(headline(handed), said);
  const comment = texts(toAdf(handed)).join('');
  assert.ok(comment.includes('Handed to a person: the model was under 80% sure, so Sherlog names no cause.'));
  assert.ok(comment.includes('Look at payments first: unsure (the model said 70%). When Sherlog was this sure, it was right 24 times in 38 (on 252 real outages).'));
  const unchecked = { ...handed, verdict: { ...handed.verdict, escalation: 'top suspect failed verification (none of c3 shows payments abnormal)' } };
  assert.match(headline(unchecked), /^Handed to a person: the code check of the first suspect's evidence failed \(none of c3 shows payments abnormal\)\. Look at payments first/);
  assert.equal(headline({ ...DONE, verdict: { answer: null, escalation: 'no suspects submitted', causes: [] } }), 'Handed to a person: Claude named no suspect.');
});

test('Rovo gets text, and why-not answers from the run', () => {
  assert.match(toText(DONE), /Root cause: payments/);
  assert.match(toText(undefined), /has not investigated/);
  assert.match(toText({ phase: 'investigating' }), /still working/);
  assert.equal(whyNot(DONE, 'Orders'), 'Why not orders: it calls payments');
  const metric = { ...DONE, verdict: { ...DONE.verdict, why_not: { orders: 'it calls payments, so its latency_ms can come from payments' } } };
  assert.equal(whyNot(metric, 'orders'), 'Why not orders: it calls payments, so its latency can come from payments'); // no metric ids
  assert.ok(toText(metric).includes('Why not orders: it calls payments, so its latency can come from payments'));
  assert.ok(texts(toAdf(metric)).includes(': it calls payments, so its latency can come from payments'));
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
  assert.match(words, /c2 Read the latency of payments: now 401 ms/); // the call in plain words, as the panel reads it
  assert.match(words, /✓ payments cites c2: c2 shows payments abnormal/);
});

test('what the fix check found reads plainly, for a team store and for the demo replay', () => {
  assert.equal(fixLine(null), null);
  assert.match(fixLine({ cleared: true, service: 'checkout', method: 'monitoring' }), /rolled back checkout.*every reading is back/);
  assert.equal(fixLine({ cleared: false, service: 'cart', method: 'monitoring', stillAbnormal: ['cache latency_ms'] }),
    'After the team rolled back cart, still abnormal: cache latency. The fix did not clear it.');
  assert.equal(fixLine({ cleared: false, service: 'db', method: 'replay', stillAbnormal: ['cart error_rate'] }),
    'Demo store: Sherlog replayed the outage with db rolled back, and it went on (cart error rate). The fix did not work.');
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
  assert.equal(sure(0.85), 'Root cause: payments, very likely. Plain code checked its evidence, and it explains both abnormal services.');
  assert.match(sure(0.84), /^Root cause: payments, likely\. /);
  const blast = (abnormal, explained) => headline({ ...DONE, verdict: { ...DONE.verdict, blast: { abnormal, explained } } });
  assert.match(blast(['payments'], ['payments']), /, and it explains the only abnormal service\.$/);
  assert.match(blast(['payments', 'orders', 'web'], ['payments', 'orders', 'web']), /, and it explains all 3 abnormal services\.$/);
  assert.match(blast(['payments', 'orders', 'web'], ['payments']), /, and it explains 1 of the 3 abnormal services\.$/);
  assert.match(blast([], []), /^Root cause: payments, very likely\. Plain code checked its evidence\.$/);
  const comment = texts(toAdf(DONE)).join('');
  assert.ok(comment.includes('Root cause: payments, very likely. Plain code checked its evidence, and it explains both abnormal services.'));
  assert.ok(comment.includes('How sure: very likely (the model said 90%). When Sherlog was this sure, it was right 165 times in 167 (on 252 real outages).'));
});

test('a fix check that ran by itself says so first, naming the request whose resolution started it', () => {
  const found = { cleared: true, service: 'checkout', method: 'monitoring' };
  assert.equal(fixLine({ ...found, auto: 'INC-7' }),
    'Checked by itself when INC-7 was resolved. After the team rolled back checkout, every reading is back to normal: the fix worked.');
  assert.ok(!fixLine(found).includes('by itself')); // the button's own check reads as before
  assert.match(fixLine({ cleared: false, service: 'db', method: 'replay', auto: 'OPS-2' }), /^Checked by itself when OPS-2 was resolved\. Demo store:/);
  const run = { kind: 'monitoring', phase: 'done', verdict: { answer: 'checkout', causes: [] }, fixCheck: { ...found, auto: 'INC-7' } };
  assert.ok(toText(run).includes('Checked by itself when INC-7 was resolved.')); // Rovo hears it too
});

test('a verdict from monitoring quotes the calibration of runs that read metrics alone, as monitoring does', () => {
  const fromStore = { ...DONE, kind: 'monitoring' };
  const howSure = texts(toAdf(fromStore)).join('');
  assert.match(howSure, /When Sherlog was this sure, it was right 61 times in 62 \(real outages, read from metrics alone\)\./);
  assert.doesNotMatch(howSure, /252 real outages/);
  assert.doesNotMatch(texts(toAdf({ ...DONE, kind: 'upload' })).join(''), /metrics alone/);
});
