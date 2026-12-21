import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toAdf, toText, whyNot, headline, title, toPirAdf, toRollbackAdf, fixLine, expectedLine } from '../src/report.js';
import { OUTSIDE_RECORD } from '../src/calibration.js';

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
    + '(the model said 70%). When Sherlog was this sure, it was right 24 times in 38 (on 252 benchmark outages).';
  assert.equal(headline(handed), said);
  const comment = texts(toAdf(handed)).join('');
  assert.ok(comment.includes('Handed to a person: the model was under 80% sure, so Sherlog names no cause.'));
  assert.ok(comment.includes('Look at payments first: unsure (the model said 70%). When Sherlog was this sure, it was right 24 times in 38 (on 252 benchmark outages).'));
  const unchecked = { ...handed, verdict: { ...handed.verdict, escalation: 'top suspect failed verification (none of c3 shows payments abnormal)' } };
  assert.match(headline(unchecked), /^Handed to a person: the code check of the first suspect's evidence failed \(none of c3 shows payments abnormal\)\. Look at payments first/);
  assert.equal(headline({ ...DONE, verdict: { answer: null, escalation: 'no suspects submitted', causes: [] } }), 'Handed to a person: Claude named no suspect.');
});

test('a verdict outside its measured record quotes no record: the comment, Rovo and the rollback request say so instead', () => {
  const quiet = { ...DONE, kind: 'monitoring', rollback: null, truth: null, quietLastMinute: true };
  const comment = toAdf(quiet);
  // no band's words either: "very likely" would claim the record this run is outside of
  assert.ok(texts(comment).includes('not measured here (the model said 90%).'));
  assert.deepEqual(comment.content.filter((n) => n.type === 'panel').map((n) => [n.attrs.panelType, texts(n).join('')]),
    [['info', 'Root cause: payments, not measured here. Plain code checked its evidence, and it explains both abnormal services.'], ['warning', OUTSIDE_RECORD]]);
  const words = [texts(comment).join(''), toText(quiet), texts(toRollbackAdf(quiet, { key: 'INC-1', summary: 's' })).join('')];
  for (const said of words) {
    assert.ok(said.includes(OUTSIDE_RECORD));
    assert.ok(!said.includes('when Sherlog was this sure'), said);
  }
  const handed = { ...quiet, verdict: { ...quiet.verdict, answer: null, escalation: 'confidence 70% is below 80%',
    causes: [{ ...quiet.verdict.causes[0], confidence: 0.7 }] } };
  assert.equal(headline(handed), 'Handed to a person: the model was under 80% sure, so Sherlog names no cause. Look at payments first: unsure (the model said 70%).');
  // careful on this site (src/careful.js): a hand-over the higher bar made says why the bar is higher; any other says nothing of it
  const careful = { since: 'INC-9', right: 1, need: 3 };
  const raised = { ...handed, careful, verdict: { ...handed.verdict, escalation: 'confidence 82% is below 85%', causes: [{ ...handed.verdict.causes[0], confidence: 0.82 }] } };
  const why = 'Handed to a person: the model was under 85% sure, so Sherlog names no cause. It asks for 85%, not 80%, on this site since its answer '
    + 'on INC-9 was judged wrong, until 3 of its answers here are judged right (1 so far).';
  assert.ok(headline(raised).startsWith(`${why} Look at payments first: `), headline(raised));
  assert.ok(texts(toAdf(raised)).join('').includes(why));
  assert.equal(headline({ ...handed, careful }), headline(handed));
  assert.equal(toText(handed).split('\n').filter((l) => l === OUTSIDE_RECORD).length, 1);
  const nothing = { ...quiet, verdict: { causes: [], nothing: { why: 'calm', service: 'db', metric: 'memory', z: 20 } } };
  assert.ok(!toText(nothing).includes(OUTSIDE_RECORD)); // no suspect named, so no record to quote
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

test('a rollback that did not stop the outage is read as an experiment: what it showed, and where to look next', () => {
  const failed = { cleared: false, service: 'cart', method: 'monitoring', stillAbnormal: ['cart latency_ms', 'db latency_ms'] };
  const before = 'After the team rolled back cart, still abnormal: cart latency, db latency. The fix did not clear it.';
  // cart is still abnormal, and a service it calls is too
  assert.equal(fixLine({ ...failed, next: { back: false, next: 'db', explains: 2, of: 2 } }), `${before} What the rollback showed: cart is `
    + "still abnormal, and so is db, which it calls: cart's trouble may come from db. Look next at db: it accounts for 2 of the 2 services still abnormal.");
  assert.match(fixLine({ ...failed, next: { back: false, next: 'db', explains: 2, of: 3, through: true } }),
    /cart is still abnormal, and so is db, which it calls through other services: cart's trouble may come from db\. Look next at db: it accounts for 2 of the 3 services still abnormal\.$/);
  assert.match(fixLine({ ...failed, next: { back: true, next: 'db', explains: 2, of: 3 } }),
    /cart reads normal now and other readings are still abnormal, so the cause is elsewhere, or cart was only part of it\. Look next at db: it accounts for 2 of the 3 services still abnormal\.$/);
  // cart is still abnormal and nothing it calls is: no other service is named
  assert.equal(fixLine({ ...failed, next: { back: false, next: null } }), `${before} What the rollback showed: cart is still abnormal, and `
    + 'nothing it calls is slow or failing. Check that the rollback took effect; if it did, the fault is not in what was rolled back.');
  // cart reads normal now and other readings are still abnormal: in the demo's replay too, and said as the one service when it is
  assert.equal(fixLine({ cleared: false, service: 'cart', method: 'replay', stillAbnormal: ['db latency_ms'], next: { back: true, next: 'db', explains: 1, of: 1 } }),
    'Demo store: Sherlog replayed the outage with cart rolled back, and it went on (db latency). The fix did not work. What the rollback showed: cart reads '
    + 'normal now and other readings are still abnormal, so the cause is elsewhere, or cart was only part of it. Look next at db: it is the one service still abnormal.');
  // a check that ran by itself says it first, and Rovo is told the same line
  const run = { ...DONE, kind: 'monitoring', rollback: null, rollbackKey: 'OPS-2', fixCheck: { ...failed, next: { back: false, next: 'db', explains: 2, of: 2 } } };
  assert.ok(toText(run).includes('Look next at db: it accounts for 2 of the 2 services still abnormal.'));
});

// the comment on the incident and its rollback request is this line (src/fix-check.js keepFix; test/fix-from-file.test.js)
test("a fix check whose symptoms stopped says so and names what is still abnormal elsewhere, to Rovo and in the review", () => {
  const fixCheck = { cleared: false, partly: true, service: 'payment', method: 'monitoring', stillAbnormal: ['cache memory', 'cache cpu'] };
  const said = "After the team rolled back payment, the outage's symptoms stopped and payment is back to normal: no latency or "
    + 'error rate is abnormal. Still abnormal elsewhere: cache memory, cache CPU. Check those before resolving.';
  assert.equal(fixLine(fixCheck), said);
  assert.equal(fixLine({ ...fixCheck, auto: 'OPS-2' }), `Checked by itself when OPS-2 was resolved. ${said}`);
  const run = { ...DONE, kind: 'monitoring', rollback: null, rollbackKey: 'OPS-2', fixCheck };
  assert.ok(toText(run).includes(said)); // Rovo
  assert.ok(texts(toPirAdf(run, { key: 'INC-1', summary: 'Checkout slow' })).join('').includes(said));
  // without `partly` the same readings are a fix that did not clear
  assert.equal(fixLine({ ...fixCheck, partly: undefined }),
    'After the team rolled back payment, still abnormal: cache memory, cache CPU. The fix did not clear it.');
});

test('what fixed will look like: written into the rollback request, then scored in the fix check, with the numbers', () => {
  const expected = [{ service: 'payment', metric: 'error_rate', healthy: 0.00208, now: 0.375, limit: 0.0091 },
    { service: 'checkout', metric: 'error_rate', healthy: 0.0138, now: 0.125, limit: 0.0233 },
    { service: 'checkout', metric: 'latency_ms', healthy: 120, now: 480, limit: 191 },
    { service: 'cart', metric: 'queue_depth', healthy: 4, now: 90, limit: 12 }];
  // "Signed", with the record entry that holds the list, only when one does; else only "Written"
  assert.equal(expectedLine(expected, 3), "Signed before the rollback (entry 3 of the incident's record), what fixed will look like: payment error rate under 0.91%; "
    + 'checkout error rate under 2.33%; checkout latency under 191 ms; and 1 more.');
  assert.equal(expectedLine(expected), 'Written before the rollback, what fixed will look like: payment error rate under 0.91%; checkout error rate under 2.33%; '
    + 'checkout latency under 191 ms; and 1 more.');
  assert.equal(expectedLine(expected.slice(0, 1), 3), "Signed before the rollback (entry 3 of the incident's record), what fixed will look like: payment error rate under 0.91%.");
  assert.equal(expectedLine([]), null);
  assert.equal(expectedLine(undefined), null);
  // the request: each reading with its limit, where it is now and where it was when healthy
  const run = { ...DONE, kind: 'monitoring', rollback: null };
  const request = texts(toRollbackAdf(run, { key: 'INC-1', summary: 'Checkout slow' }, null, expected)).join('');
  assert.ok(request.includes('What fixed will look like: written now, before the rollback. These 4 readings are '
    + 'abnormal now and must come back under their limits; the fix check is scored against this list, and still judges every other reading.'), request);
  assert.ok(!request.includes('igned'), 'the request is filed before the record entry is written, so it does not say signed');
  assert.ok(request.includes('payment error rate: under 0.91% (now 37.5%, about 0.208% when healthy)'), request);
  assert.ok(request.includes('cart queue_depth: under 12 (now 90, about 4 when healthy)'), request);
  const one = texts(toRollbackAdf(run, { key: 'INC-1', summary: 'Checkout slow' }, null, expected.slice(0, 1))).join('');
  assert.ok(one.includes('This reading is abnormal now and must come back under its limit;'), one);
  const full = Array.from({ length: 8 }, () => expected[0]);
  assert.ok(texts(toRollbackAdf(run, { key: 'INC-1', summary: 's' }, null, full)).join('').includes('These 8 readings are the most abnormal now and must'));
  for (const none of [null, []]) assert.ok(!texts(toRollbackAdf(run, { key: 'INC-1', summary: 's' }, null, none)).join('').includes('What fixed will look like'));
  // the fix check, scored against them: said after what the check found, and before what a failed rollback showed
  const held = (back) => expected.map((r, i) => ({ service: r.service, metric: r.metric, limit: r.limit, now: back[i] ? r.healthy : r.now, back: back[i] }));
  const fix = { cleared: true, service: 'payment', method: 'monitoring', stillAbnormal: [] };
  assert.equal(fixLine({ ...fix, expected: held([true, true, true, true]), expectedEntry: 3 }), 'After the team rolled back payment, every reading is back to normal: the fix worked. '
    + "Signed before the rollback (entry 3 of the incident's record): 4 readings had to come back under their limits, and 4 of 4 did (payment error rate is 0.208%, limit 0.91%; "
    + 'checkout error rate is 1.38%, limit 2.33%; checkout latency is 120 ms, limit 191 ms; and 1 more).');
  assert.equal(fixLine({ cleared: false, service: 'payment', method: 'monitoring', stillAbnormal: ['payment error_rate'], next: { back: false, next: null },
    expected: [{ ...held([false])[0] }] }), 'After the team rolled back payment, still abnormal: payment error rate. The fix did not clear it. '
    + 'Written before the rollback: 1 reading had to come back under its limit, and 0 of 1 did (payment error rate is 37.5%, limit 0.91%). '
    + 'What the rollback showed: payment is still abnormal, and nothing it calls is slow or failing. Check that the rollback took effect; if it did, '
    + 'the fault is not in what was rolled back.');
  assert.match(fixLine({ ...fix, method: 'replay', expected: [{ service: 'payment', metric: 'error_rate', limit: 0.0091, now: null, back: false }] }),
    /and it stopped\. Written before the rollback: 1 reading had to come back under its limit, and 0 of 1 did \(payment error rate has no data now, limit 0\.91%\)\. On your own store,/);
  // Rovo and the review say it too
  const checked = { ...run, rollbackKey: 'OPS-2', fixCheck: { ...fix, expected: held([true, true, true, true]) } };
  assert.ok(toText(checked).includes('and 4 of 4 did (payment error rate is 0.208%, limit 0.91%;'));
  assert.ok(texts(toPirAdf(checked, { key: 'INC-1', summary: 'Checkout slow' })).join('').includes('and 4 of 4 did (payment error rate is 0.208%, limit 0.91%;'));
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
  assert.ok(comment.includes('How sure: very likely (the model said 90%). When Sherlog was this sure, it was right 165 times in 167 (on 252 benchmark outages).'));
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
  assert.match(howSure, /When Sherlog was this sure, it was right 267 times in 268 \(benchmark outages, read from metrics alone\)\./);
  assert.doesNotMatch(howSure, /252 benchmark outages/);
  assert.doesNotMatch(texts(toAdf({ ...DONE, kind: 'upload' })).join(''), /metrics alone/);
});

// --- nothing stands out (src/nothing-stands-out.js) -----------------------------------------------------------------

const QUIET = { kind: 'monitoring', phase: 'done', demo: false, end: 1765000000,
  firstLook: { by: 'graph', suspects: [{ service: 'cart', metric: 'cpu_pct', normal: 30, now: 39.3 }] },
  verdict: { causes: [], nothing: { why: 'weak', service: 'cart', metric: 'cpu_pct', z: 6.2 } } };

test('nothing stood out: the comment, Rovo and the review name no root cause, say why, and keep the first look', () => {
  const said = 'Nothing stands out: the strongest reading, the CPU of cart, is 6.2 standard deviations above its healthy level, under 10. '
    + 'Sherlog names no root cause and did not ask Claude.';
  assert.equal(headline(QUIET), said);
  const doc = toAdf(QUIET);
  assert.deepEqual(doc.content.filter((n) => n.type === 'panel').map((n) => [n.attrs.panelType, texts(n)[0]]), [['note', 'Nothing stands out: ']]);
  const body = texts(doc).join('');
  for (const part of ['First look, by plain rules (no AI)', '1. cart: CPU about 39.3%, normally 30%', 'it said so for 134 of 148 quiet windows',
    'choose Investigate with Claude anyway', 'Read inside Atlassian by plain code, with no AI.']) assert.ok(body.includes(part), part);
  assert.ok(!body.includes('Review the drafts') && !body.includes('How sure'));
  assert.deepEqual(toText(QUIET).split('\n').slice(0, 4), [title(QUIET), said, 'First look, by plain rules (no AI):', '1. cart: CPU about 39.3%, normally 30%']);
  const review = texts(toPirAdf(QUIET, { key: 'INC-7', summary: 'Checkout is slow' })).join('\n');
  assert.match(review, /^Written by Sherlog from its first look: plain code read the monitoring, nothing stood out, and Claude was not asked\.$/m);
  assert.ok(!review.includes('A Claude agent read the incident'));
  assert.match(review, /^What Sherlog saw$/m);
  assert.ok(!review.includes('Root cause and evidence'));
  assert.match(review, /^Find what opened this incident: nothing in the monitoring Sherlog read stood out\.$/m);
  assert.match(review, /^If no outage was going on, tune the alert or the process that opened this incident\.$/m);
});

test('a verdict a person asked for anyway says that "how sure" was measured where something stood out', () => {
  const anyway = { ...DONE, kind: 'monitoring', anyway: true };
  const note = 'Nothing stood out in these readings, and a person asked Claude to investigate anyway.';
  assert.ok(texts(toAdf(anyway)).join('').includes(note));
  assert.ok(toText(anyway).includes(note));
  assert.ok(!toText(DONE).includes(note));
});

test('a run from monitoring with a Loki says in the comment and to Rovo what it read of the logs, or that it read none and why', () => {
  const run = { ...DONE, kind: 'monitoring', logs: { read: true, lines: 42, services: 3 } };
  const read = '42 warning and error lines from 3 services, read from Loki up to just after the alarm, for Claude beside the metrics.';
  assert.ok(texts(toAdf(run)).join('').includes(`Logs: ${read}`));
  assert.ok(toText(run).split('\n').includes(`Logs: ${read}`));
  const failed = { ...run, logs: { read: false, why: 'Loki answered 401: check its token in Sherlog settings.' } };
  const notRead = 'Logs: not read, so this verdict rests on the metrics alone. Loki answered 401: check its token in Sherlog settings.';
  assert.ok(texts(toAdf(failed)).join('').includes(notRead));
  assert.ok(toText(failed).split('\n').includes(notRead));
  // with no Loki in settings, nothing is said of logs at all
  assert.equal(/Logs:/.test(texts(toAdf(DONE)).join('') + toText(DONE)), false);
});

test('a verdict whose logs were tampered with warns the reader, in the comment and to Rovo', () => {
  const tampered = { ...DONE, verdict: { ...DONE.verdict, tampering: { lines: 3, services: ['frontend'] } } };
  const said = '3 log lines from frontend told the investigator what caused the incident or what to do.';
  assert.ok(texts(toAdf(tampered)).join('').includes(`Possible tampering: ${said}`));
  assert.ok(toText(tampered).includes(`Possible tampering: ${said}`));
  assert.ok(!toText(DONE).includes('Possible tampering'));
});
