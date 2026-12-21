import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize, toRow, slim, propertyOf, judgementOf, carefulOf, wrongLeftBy, wilson, median, durationWords, verdictTimes, repeatCulprits, culpritLine,
  valueTiles, practiceLine, countLine, worldOf } from '../src/dashboard.js';

const RUNS = [
  { issueKey: 'INC-1', kind: 'drill', phase: 'done', service: 'payments', fault: 'latency', updatedAt: 3,
    verdict: { answer: 'payments', causes: [{ service: 'payments', confidence: 0.85 }] },
    rollback: { service: 'payments', proves: true }, truth: { root: 'payments', aiRight: true }, pirUrl: 'https://x/p' },
  { issueKey: 'INC-2', kind: 'sample', phase: 'done', updatedAt: 5, feedback: { right: true },
    verdict: { answer: 'cache', causes: [{ service: 'cache', confidence: 0.85 }] } },
  { issueKey: 'INC-3', kind: 'moriarty', phase: 'done', updatedAt: 4,
    verdict: { answer: null, escalation: 'confidence 55% is below 80%', causes: [{ service: 'catalog', confidence: 0.55 }] },
    rollback: { service: 'catalog', proves: false }, duel: { sherlogWon: false, score: { sherlog: 3, moriarty: 6 } } },
  { issueKey: 'INC-4', kind: 'upload', phase: 'investigating', updatedAt: 6 },
  { issueKey: 'INC-5', kind: 'upload', phase: 'done', updatedAt: 2, feedback: { right: false, cause: 'db' },
    verdict: { answer: 'api', causes: [{ service: 'api', confidence: 0.9 }] } },
];

test('the totals count only finished runs, and say what each number is out of', () => {
  assert.deepEqual(summarize(RUNS), {
    finished: 4, running: 1, answered: 3, handedOver: 1, nothingStoodOut: 0,
    fixChecked: 0, fixVerified: 0, fixDemo: 0, fixPartly: 0, duel: { sherlog: 3, moriarty: 6 }, truthKnown: 1, truthRight: 1,
    judged: 4, judgedRight: 2, judgedBy: { team: 2, fix: 0, rollback: 2 }, rollbacksRequested: 0,
    careful: { since: 'INC-5', right: 0, need: 3 }, // the team said its answer from their file was wrong
  });
  assert.deepEqual(summarize([]), {
    finished: 0, running: 0, answered: 0, handedOver: 0, nothingStoodOut: 0, fixChecked: 0, fixVerified: 0, fixDemo: 0, fixPartly: 0, duel: null,
    truthKnown: 0, truthRight: 0, judged: 0, judgedRight: 0, judgedBy: { team: 0, fix: 0, rollback: 0 }, rollbacksRequested: 0, careful: null,
  });
});

test('a row says what was run, the verdict, the proof and what the team said', () => {
  assert.deepEqual(toRow(RUNS[0]), { issueKey: 'INC-1', what: 'Drill: payments · latency', verdict: 'payments · very likely',
    answered: true, proof: 'Outage stopped', checked: true, proved: true, partly: false, team: 'Right: the lab broke payments',
    review: 'https://x/p', reviewText: 'Open', when: 3 });
  assert.equal(toRow(RUNS[2]).verdict, 'Handed to a person · first suspect catalog');
  // a run outside what "how sure" was measured on says so in its row and under Earlier runs, as its panel does
  const outside = { kind: 'monitoring', phase: 'done', quietLastMinute: true, verdict: { answer: 'payment', causes: [{ service: 'payment', confidence: 0.9 }] } };
  assert.equal(toRow(slim('run:INC-9', outside)).verdict, 'payment · not measured here');
  assert.equal(toRow(slim('run:INC-9', { ...outside, quietLastMinute: false })).verdict, 'payment · very likely');
  assert.equal(toRow(RUNS[2]).proof, 'Outage kept going');
  assert.equal(toRow(RUNS[3]).verdict, 'Working…');
  assert.equal(toRow(RUNS[4]).team, 'Corrected: db');
  assert.equal(toRow(RUNS[1]).team, 'Confirmed');
});

test('only what the page shows leaves storage: no drafts, no reasons', () => {
  const kept = slim('run:INC-2', { ...RUNS[1], verdict: { ...RUNS[1].verdict, ticket_note: 'draft', customer_update: 'draft' } });
  assert.equal(kept.issueKey, 'INC-2');
  assert.equal(kept.verdict.ticket_note, undefined);
  assert.equal(kept.verdict.customer_update, undefined);
  assert.deepEqual(slim('run:INC-1', RUNS[0]).truth, { root: 'payments', aiRight: true });
});

test("a verified fix is the proof for a team's own incident", () => {
  const run = { issueKey: 'INC-4', kind: 'monitoring', phase: 'done', updatedAt: 1, verdict: { answer: 'checkout', causes: [] },
    fixCheck: { cleared: true, service: 'checkout', method: 'monitoring' } };
  assert.equal(toRow(run).proof, 'Fix verified');
  assert.equal(toRow(run).proved, true);
  assert.equal(toRow({ ...run, fixCheck: { cleared: false, service: 'cart' } }).proof, 'Fix did not clear it');
  assert.deepEqual(slim('run:INC-4', run).fixCheck, run.fixCheck);
});

test("a fix check whose symptoms stopped is shown so, neither proved nor failed, and counted apart from fixes verified", () => {
  const partly = { issueKey: 'INC-4', kind: 'monitoring', phase: 'done', updatedAt: 1, verdict: { answer: 'checkout', causes: [] },
    fixCheck: { cleared: false, partly: true, service: 'checkout', method: 'monitoring', stillAbnormal: ['cache memory'] } };
  assert.deepEqual([toRow(partly).proof, toRow(partly).proved, toRow(partly).partly], ['Symptoms stopped', false, true]);
  assert.equal(propertyOf(partly).proof, 'symptoms_stopped');
  const verified = { ...partly, fixCheck: { cleared: true, service: 'checkout', method: 'monitoring', stillAbnormal: [] } };
  const t = summarize([partly, verified, { ...partly, fixCheck: { cleared: false } }]);
  assert.deepEqual([t.fixChecked, t.fixVerified, t.fixPartly], [3, 1, 1]);
  // a lab rollback is the proof shown first, and it is never partly
  assert.equal(toRow({ ...partly, rollback: { service: 'checkout', proves: false } }).partly, false);
});

test("the team's fix checks are counted apart from the lab's rollbacks", () => {
  const done = (fixCheck) => ({ phase: 'done', kind: 'monitoring', updatedAt: 1, verdict: { answer: 'db', causes: [] }, fixCheck });
  const t = summarize([done({ cleared: true }), done({ cleared: false }), done(undefined)]);
  assert.equal(t.fixChecked, 2);
  assert.equal(t.fixVerified, 1);
  assert.equal(t.judgedBy.rollback, 0);
});

test('the verdict as a JQL-searchable property: what state, which service, how sure, what proved it', () => {
  const answered = { phase: 'done', kind: 'monitoring', verdict: { answer: 'payments', causes: [{ service: 'payments', confidence: 0.85 }] },
    fixCheck: { cleared: true } };
  assert.deepEqual(propertyOf(answered), { state: 'answered', root: 'payments', suspect: 'payments', confidence: 85, proof: 'fix_verified', kind: 'monitoring' });
  const handed = { phase: 'done', kind: 'upload', verdict: { answer: null, causes: [{ service: 'cart', confidence: 0.6 }] } };
  assert.deepEqual(propertyOf(handed), { state: 'handed_over', root: '', suspect: 'cart', confidence: 60, proof: 'none', kind: 'upload' });
  assert.equal(propertyOf({ phase: 'done', kind: 'drill', verdict: { answer: 'a', causes: [] }, rollback: { proves: true } }).proof, 'rollback_stopped');
  assert.equal(propertyOf({ phase: 'failed' }).state, 'failed');
  assert.equal(propertyOf({ phase: 'investigating' }).state, 'investigating');
});

test('a run where nothing stood out is counted apart from hand-overs, shown in words and searchable', () => {
  const quiet = { issueKey: 'INC-6', kind: 'monitoring', phase: 'done', updatedAt: 7,
    verdict: { causes: [], nothing: { why: 'calm', service: 'db', metric: 'memory', z: 22.4 } } };
  const kept = slim('run:INC-6', quiet);
  assert.deepEqual(kept.verdict, { answer: null, escalation: null, nothing: true, causes: [] });
  assert.equal(kept.metric, null); // no root cause, so no reading to match "Seen before" by
  assert.equal(toRow(kept).verdict, 'Nothing stands out');
  const t = summarize([...RUNS, kept]);
  assert.deepEqual([t.finished, t.answered, t.handedOver, t.nothingStoodOut], [5, 3, 1, 1]);
  assert.equal(propertyOf(quiet).state, 'nothing_stands_out');
  assert.equal(slim('run:INC-2', RUNS[1]).verdict.nothing, undefined);
});

// --- the leader's view: how Sherlog has done here, from what each run keeps ---------------------------------------

const MIN = 60_000;
const HOUR = 60 * MIN;
/** A finished run from the team's monitoring on issue `key`, slimmed as the dashboard gets it. */
const team = (key, extra = {}) => ({ ...slim(`run:${key}`, { kind: 'monitoring', phase: 'done', updatedAt: 10 * HOUR,
  verdict: { answer: 'checkout', causes: [{ service: 'checkout', confidence: 0.9 }] } }), ...extra });

test("a verdict is judged by the team's word first, then a fix check, then a lab rollback; never by symptoms alone", () => {
  assert.deepEqual(judgementOf(team('A-1', { feedback: { right: false }, fixCheck: { cleared: true } })), { by: 'team', right: false });
  assert.deepEqual(judgementOf(team('A-1', { fixCheck: { cleared: true }, rollback: { proves: false } })), { by: 'fix', right: true });
  assert.deepEqual(judgementOf(team('A-1', { fixCheck: { cleared: false } })), { by: 'fix', right: false });
  // a chain of rollbacks: the answer is wrong once its own rollback left the outage going, or another service's stopped it
  assert.deepEqual(judgementOf(team('A-1', { tried: [{ service: 'checkout' }] })), { by: 'fix', right: false });
  assert.deepEqual(judgementOf(team('A-1', { tried: [{ service: 'checkout' }], fixCheck: { cleared: true, service: 'cache', named: 'checkout' } })), { by: 'fix', right: false });
  assert.deepEqual(judgementOf(team('A-1', { fixCheck: { cleared: true, service: 'cache', named: 'checkout' } })), { by: 'fix', right: false });
  // another service rolled back first (a demo's wrong one, on purpose) judges nothing; the answer's own rollback then does
  assert.equal(judgementOf(team('A-1', { fixCheck: { cleared: false, service: 'cart', named: 'checkout' } })), null);
  assert.equal(judgementOf(team('A-1', { tried: [{ service: 'cart' }] })), null);
  assert.deepEqual(judgementOf(team('A-1', { tried: [{ service: 'cart' }], fixCheck: { cleared: true, service: 'checkout', tried: ['cart'] } })), { by: 'fix', right: true });
  assert.deepEqual(judgementOf(team('A-1', { tried: [{ service: 'cart' }], fixCheck: { cleared: false, service: 'checkout', tried: ['cart'] } })), { by: 'fix', right: false });
  assert.deepEqual(judgementOf(team('A-1', { rollback: { proves: true } })), { by: 'rollback', right: true });
  assert.deepEqual(judgementOf(team('A-1', { rollback: { proves: false } })), { by: 'rollback', right: false });
  assert.equal(judgementOf(team('A-1', { fixCheck: { cleared: false, partly: true } })), null, 'symptoms that stopped judge nothing');
  assert.equal(judgementOf(team('A-1')), null);
  assert.equal(judgementOf(team('A-1', { phase: 'investigating', feedback: { right: true } })), null);
  // nothing stood out: no cause was named, so there is nothing to be right or wrong about
  assert.equal(judgementOf(team('A-1', { verdict: { answer: null, causes: [], nothing: true }, feedback: { right: true } })), null);
  // a hand-over is judged on its first suspect
  assert.deepEqual(judgementOf(team('A-1', { verdict: { answer: null, causes: [{ service: 'cart' }] }, feedback: { right: true } })),
    { by: 'team', right: true });
});

test('the Wilson 95% interval: known values, the edges, and never outside 0 to 1', () => {
  const near = (got, want) => assert.ok(Math.abs(got - want) < 5e-4, `${got} is not ${want}`);
  const [lo, hi] = wilson(7, 10);
  near(lo, 0.3968); near(hi, 0.8922);
  const [allLo, allHi] = wilson(10, 10);
  near(allLo, 0.7225); assert.equal(allHi, 1);
  const [noneLo, noneHi] = wilson(0, 10);
  assert.equal(noneLo, 0); near(noneHi, 0.2775);
  const [halfLo, halfHi] = wilson(50, 100);
  near(halfLo, 0.4038); near(halfHi, 0.5962);
  assert.equal(wilson(0, 0), null);
});

test('a median is the middle value, or the mean of the two middle ones', () => {
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([7]), 7);
  assert.equal(median([]), null);
});

test('a duration in words a person reads at a glance', () => {
  assert.deepEqual([0, 59_999, MIN, 89_999, 90_000, 59 * MIN, 60 * MIN, 61 * MIN, 47 * HOUR + 59 * MIN, 48 * HOUR, 84 * HOUR].map(durationWords),
    ['under a minute', 'under a minute', '1 min', '1 min', '2 min', '59 min', '1 h', '1 h 1 min', '47 h 59 min', '2 days', '4 days']);
});

test("incident to verdict: from the issue's creation in Jira to the verdict, for incidents from monitoring or a file only", () => {
  const runs = [
    team('A-1', { created: 10 * HOUR - 4 * MIN }),
    team('A-2', { created: 10 * HOUR - 2 * MIN, kind: 'upload' }),
    team('A-3', { created: 10 * HOUR - 9 * MIN, demo: true }),
    team('A-4', { created: 10 * HOUR - HOUR, kind: 'sample' }), // run on any issue whenever someone asks: not timed
    team('A-5', { created: 10 * HOUR - HOUR, kind: 'drill' }),
    team('A-6', { created: null }), // Jira gave no creation time
    team('A-7', { created: 11 * HOUR }), // a clock that disagrees: never a negative time
    team('A-8', { created: 9 * HOUR, phase: 'investigating' }),
  ];
  assert.deepEqual(verdictTimes(runs), [
    { issueKey: 'A-1', ms: 4 * MIN, demo: false }, { issueKey: 'A-2', ms: 2 * MIN, demo: false }, { issueKey: 'A-3', ms: 9 * MIN, demo: true },
  ]);
  assert.deepEqual(verdictTimes([team('A-1', { created: 10 * HOUR })]), [{ issueKey: 'A-1', ms: 0, demo: false }]);
});

test('repeat culprits: a service named more than once in the same world as "Seen before", with how its fixes went', () => {
  const runs = [
    team('A-1', { fixCheck: { cleared: true } }),
    team('A-2', { fixCheck: { cleared: false } }),
    team('A-3', { verdict: { answer: null, causes: [{ service: 'checkout' }] } }), // a hand-over's first suspect counts
    team('A-4', { verdict: { answer: 'cart', causes: [] } }),
    team('A-5', { verdict: { answer: 'cart', causes: [] }, kind: 'upload' }),
    team('A-6', { verdict: { answer: 'cart', causes: [] }, demo: true }), // the demo shop is another world
    team('A-7', { verdict: { answer: 'db', causes: [] }, kind: 'sample' }), // a sample or drill has no memory
    team('A-8', { verdict: { answer: 'db', causes: [] }, kind: 'drill' }),
    team('A-9', { verdict: { answer: 'cart', causes: [] }, phase: 'failed' }),
    team('A-10', { verdict: { answer: null, causes: [], nothing: true } }),
    team('A-11', { verdict: { answer: null, causes: [], nothing: true } }),
    team('A-12', { verdict: { answer: 'cart', causes: [] }, demo: true }),
  ];
  assert.deepEqual(repeatCulprits(runs), [
    { service: 'checkout', demo: false, times: 3, checked: 2, cleared: 1 },
    { service: 'cart', demo: false, times: 2, checked: 0, cleared: 0 },
    { service: 'cart', demo: true, times: 2, checked: 0, cleared: 0 },
  ]);
  assert.deepEqual(repeatCulprits(runs.slice(3, 5).reverse()).map((c) => c.service), ['cart']);
  assert.deepEqual(repeatCulprits([team('A-1')]), []);
  // a fix that another service's rollback brought is not this root cause's fix
  const chained = { fixCheck: { cleared: true, service: 'cache', named: 'checkout' } };
  assert.deepEqual(repeatCulprits([team('A-1', chained), team('A-2', { fixCheck: { cleared: true } })]),
    [{ service: 'checkout', demo: false, times: 2, checked: 2, cleared: 1 }]);
  // what the dashboard keeps of a chain of rollbacks: the services whose rollback did not stop the outage, nothing more
  assert.deepEqual(slim('run:A-1', { kind: 'monitoring', phase: 'done', verdict: { answer: 'checkout', causes: [] },
    tried: [{ service: 'checkout', rollbackKey: 'A-2', next: { back: false, next: 'cache' } }] }).tried, [{ service: 'checkout' }]);
  assert.equal('tried' in team('A-1'), false);
  assert.equal(culpritLine({ service: 'checkout', demo: false, times: 3, checked: 2, cleared: 1 }),
    'checkout: root cause of 3 incidents · the fix cleared it 1 of 2 times it was checked');
  assert.equal(culpritLine({ service: 'cart', demo: true, times: 2, checked: 0, cleared: 0 }),
    'cart (demo shop): root cause of 2 incidents · no fix checked yet');
  assert.equal(culpritLine({ service: 'cart', demo: false, times: 2, checked: 1, cleared: 1 }),
    'cart: root cause of 2 incidents · the fix cleared it 1 of 1 time it was checked');
});

test('two culprits named as often are listed by name', () => {
  const runs = ['db', 'api', 'db', 'api'].map((answer, i) => team(`A-${i}`, { verdict: { answer, causes: [] } }));
  assert.deepEqual(repeatCulprits(runs).map((c) => c.service), ['api', 'db']);
});

const tilesOf = (runs) => Object.fromEntries(valueTiles(runs).map((t) => [t.label, [t.value, t.detail]]));

test("accuracy here: right of judged, with too few to say under 10, and the Wilson interval from 10", () => {
  const few = [team('A-1', { feedback: { right: true } }), team('A-2', { fixCheck: { cleared: true } }),
    team('A-3', { fixCheck: { cleared: false } }), team('A-4', { rollback: { proves: true } }), team('A-5')];
  assert.deepEqual(tilesOf(few)['Accuracy here'], ['3 of 4 right',
    "Too few to say yet: under 10 judged. Judged by the team's word on 1, fix checks on 2, lab rollbacks on 1."]);
  const ten = Array.from({ length: 10 }, (_, i) => team(`A-${i}`, { feedback: { right: i < 7 } }));
  assert.deepEqual(tilesOf(ten)['Accuracy here'], ['7 of 10 right',
    "Likely between 40% and 89% of the time (a 95% interval). Judged by the team's word on 10."]);
  assert.deepEqual(tilesOf([team('A-1')])['Accuracy here'], ['Not judged yet',
    'Answer "Was Sherlog right?" on an incident, or check the fix after a rollback: each one counts here.']);
  assert.equal(tilesOf([team('A-1', { fixCheck: { cleared: true } })])['Accuracy here'][1],
    'Too few to say yet: under 10 judged. Judged by fix checks on 1.');
});

test('incident to verdict: the median and the slowest, and which incidents were timed', () => {
  const runs = [team('A-1', { created: 10 * HOUR - 4 * MIN }), team('A-2', { created: 10 * HOUR - 2 * MIN }),
    team('A-3', { created: 10 * HOUR - 2 * HOUR, demo: true })];
  assert.deepEqual(tilesOf(runs)['Incident to verdict (median)'], ['4 min',
    "Slowest 2 h, A-3. Timed from the incident's creation in Jira to Sherlog's verdict, over 3 incidents from monitoring or a file, 1 of them a demo."]);
  assert.deepEqual(tilesOf(runs.slice(0, 1))['Incident to verdict (median)'], ['4 min',
    "Slowest 4 min, A-1. Timed from the incident's creation in Jira to Sherlog's verdict, over 1 incident from monitoring or a file."]);
  assert.deepEqual(tilesOf([team('A-1', { kind: 'sample', created: 0 })])['Incident to verdict (median)'], ['No incidents timed yet',
    "Timed from an incident's creation in Jira to Sherlog's verdict, for incidents investigated from monitoring or a file."]);
});

test('hand-overs: how many verdicts went to a person, against those Sherlog named on its own', () => {
  const runs = [team('A-1'), team('A-2'), team('A-3', { verdict: { answer: null, causes: [{ service: 'cart' }] } })];
  assert.deepEqual(tilesOf(runs)['Handed to a person'], ['1 of 3',
    'Sherlog named the cause on its own in 2. It hands over when under 80% sure, or when its evidence fails the check.']);
  const quiet = [...runs, team('A-4', { verdict: { answer: null, causes: [], nothing: true } })];
  assert.deepEqual(tilesOf(quiet)['Handed to a person'], ['1 of 4',
    'Sherlog named the cause on its own in 2; nothing stood out in 1. It hands over when under 80% sure, or when its evidence fails the check.']);
  // careful (src/careful.js): the newest of its own answers judged wrong has fewer than 3 judged right after it
  const wrong = team('A-5', { updatedAt: HOUR, feedback: { right: false } });
  const rightAt = (n) => team(`B-${n}`, { updatedAt: HOUR + n, fixCheck: { cleared: true } });
  assert.equal(carefulOf([team('A-1'), rightAt(1)]), null);
  assert.deepEqual(carefulOf([wrong]), { since: 'A-5', right: 0, need: 3 });
  assert.deepEqual(carefulOf([rightAt(2), team('A-1'), wrong, rightAt(1)]), { since: 'A-5', right: 2, need: 3 }); // unjudged ones count for nothing
  assert.equal(carefulOf([wrong, rightAt(1), rightAt(2), rightAt(3)]), null); // three judged right since: its usual bar again
  assert.deepEqual(carefulOf([wrong, rightAt(1), rightAt(2), rightAt(3), team('A-7', { updatedAt: 2 * HOUR, fixCheck: { cleared: false } })]),
    { since: 'A-7', right: 0, need: 3 }); // and a fix check that found the outage still going starts it again
  // investigated again, the run that replaced a wrong answer carries its time (`wrongBefore`, start.js): still counted, and still slimmed
  const again = team('A-5', { updatedAt: 3 * HOUR, wrongBefore: HOUR });
  assert.deepEqual([wrongLeftBy(wrong), wrongLeftBy(again), wrongLeftBy(rightAt(1)), wrongLeftBy({ ...wrong, demo: true })], [HOUR, HOUR, null, null]);
  assert.deepEqual(carefulOf([again, rightAt(1)]), { since: 'A-5', right: 1, need: 3 });
  assert.equal(carefulOf([again, rightAt(1), rightAt(2), rightAt(3)]), null);
  assert.equal(slim('run:A-5', { kind: 'monitoring', phase: 'queued', wrongBefore: HOUR }).wrongBefore, HOUR);
  // a demo, the sample outage, or a hand-over whose first suspect was wrong, is no answer of its own from the team's telemetry
  assert.equal(carefulOf([{ ...wrong, demo: true }, { ...wrong, kind: 'sample' },
    team('A-6', { verdict: { answer: null, causes: [{ service: 'cart' }] }, feedback: { right: false } })]), null);
  assert.deepEqual(tilesOf([...runs, wrong])['Handed to a person'], ['1 of 4', 'Sherlog named the cause on its own in 3. For now it hands over when under 85% sure, '
    + 'not 80%: its answer on A-5 was judged wrong, and it stays careful until 3 of its answers here are judged right (0 so far). '
    + 'It also hands over when its evidence fails the check.']);
});

test('fixes verified after the team\'s rollback, and the rollbacks requested through Sherlog', () => {
  const asked = (extra) => team('A-1', { rollbackRequested: true, ...extra });
  assert.deepEqual(tilesOf([asked({ fixCheck: { cleared: true } }), asked({ fixCheck: { cleared: false, partly: true } }), asked({}), team('A-4')])['Fixes verified'],
    ['1 of 2', "After the team's rollback. 3 rollbacks requested through Sherlog; symptoms stopped in 1, not verified."]);
  assert.deepEqual(tilesOf([asked({ fixCheck: { cleared: true } })])['Fixes verified'],
    ['1 of 1', "After the team's rollback. 1 rollback requested through Sherlog."]);
  // a demo's fix check is Sherlog's replay of the demo outage with the service rolled back: nobody's rollback
  assert.deepEqual(tilesOf([asked({ fixCheck: { cleared: true }, demo: true })])['Fixes verified'],
    ['1 of 1', "In the demo store's replay. 1 rollback requested through Sherlog."]);
  assert.deepEqual(tilesOf([asked({ fixCheck: { cleared: true }, demo: true }), asked({ fixCheck: { cleared: false } })])['Fixes verified'],
    ['1 of 2', "After the team's rollback (1 in the demo store's replay). 2 rollbacks requested through Sherlog."]);
  assert.deepEqual(tilesOf([asked({})])['Fixes verified'],
    ['None checked yet', '1 rollback requested through Sherlog. A fix is checked once its rollback request is done.']);
  assert.deepEqual(tilesOf([team('A-1')])['Fixes verified'],
    ['None checked yet', 'No rollback requested through Sherlog yet. A fix is checked once its rollback request is done.']);
});

test('the leader\'s tiles come in one order, and none while nothing has finished', () => {
  assert.deepEqual(valueTiles([team('A-1')]).map((t) => t.label),
    ['Accuracy here', 'Incident to verdict (median)', 'Handed to a person', 'Fixes verified']);
  assert.deepEqual(valueTiles([team('A-1', { phase: 'investigating' })]), []);
  assert.deepEqual(valueTiles([]), []);
});

test('practice runs and the count are said in a line each, apart from the leader\'s tiles', () => {
  assert.equal(practiceLine(summarize(RUNS)),
    'Practice: the first suspect was right in 1 of 1 lab drills and demos where the truth is known. Sherlog vs Moriarty: 3 : 6.');
  assert.equal(practiceLine(summarize([RUNS[0]])), 'Practice: the first suspect was right in 1 of 1 lab drills and demos where the truth is known.');
  assert.equal(practiceLine(summarize([RUNS[2]])), 'Practice: Sherlog vs Moriarty: 3 : 6.');
  assert.equal(practiceLine(summarize([team('A-1')])), null);
  assert.equal(countLine(summarize(RUNS)), '4 investigations finished, 1 running now.');
  assert.equal(countLine(summarize([team('A-1')])), '1 investigation finished.');
});

test('a row says why there is no proof, no word from the team or no review, never "n/a"', () => {
  const words = (run) => { const r = toRow(run); return [r.proof, r.checked, r.team, r.reviewText]; };
  assert.deepEqual(words(team('A-1')), ['No rollback yet', false, 'Not judged yet', 'Not written yet']);
  assert.deepEqual(words(team('A-1', { rollbackRequested: true })), ['Rollback requested, fix not checked yet', false, 'Not judged yet', 'Not written yet']);
  assert.deepEqual(words(team('A-1', { verdict: { answer: null, causes: [{ service: 'cart' }] } }))[0], 'Handed to a person');
  assert.deepEqual(words(team('A-1', { verdict: { answer: null, causes: [], nothing: true } }))[0], 'Nothing to roll back');
  assert.deepEqual(words(team('A-1', { kind: 'sample' }))[0], 'A sample: nothing to roll back');
  assert.deepEqual(words(team('A-1', { kind: 'drill', rollback: null }))[0], 'The lab did not roll back');
  assert.deepEqual(words(team('A-1', { phase: 'investigating', verdict: null })), ['Waiting for the verdict', false, 'No verdict yet', 'No verdict yet']);
  assert.deepEqual(words(team('A-1', { phase: 'failed', verdict: null })), ['No verdict', false, 'No verdict yet', 'No verdict yet']);
  assert.deepEqual(words(team('A-1', { pirUrl: 'https://x/p' })).at(-1), 'Open');
  assert.equal(toRow(team('A-1', { fixCheck: { cleared: true } })).checked, true);
  assert.equal(toRow(team('A-1', { rollback: { proves: false } })).checked, true);
  // the lab and the demo know the truth: said, and whether Sherlog's first suspect matched it
  assert.equal(toRow(RUNS[0]).team, 'Right: the lab broke payments');
  assert.equal(toRow({ ...RUNS[0], truth: { root: 'cart', aiRight: false } }).team, 'Missed: the lab broke cart');
  assert.equal(toRow(team('A-1', { demo: true, truth: { root: 'checkout', aiRight: true } })).team, 'Right: the demo broke checkout');
  assert.equal(toRow({ ...RUNS[2], truth: null }).team, 'The lab knows the truth');
  assert.equal(toRow(team('A-1', { demo: true })).team, 'The demo knows the truth');
});

test("a rollback requested through Sherlog is kept on the slimmed run, without the request's key", () => {
  assert.equal(slim('run:A-1', { phase: 'done', rollbackKey: 'OPS-42' }).rollbackRequested, true);
  assert.equal(slim('run:A-1', { phase: 'done' }).rollbackRequested, false);
  assert.equal(slim('run:A-1', { phase: 'done', rollbackKey: 'OPS-42' }).rollbackKey, undefined);
});

test("only a run on the demo store's monitoring is from the demo shop; a hand-over's reading needs the first look's suspects", () => {
  assert.equal(worldOf({ kind: 'monitoring', demo: true }), 'demo');
  assert.equal(worldOf({ kind: 'upload', demo: true }), 'team');
  assert.equal(worldOf({ kind: 'sample', demo: true }), null);
  const handed = { phase: 'done', kind: 'monitoring', verdict: { answer: null, causes: [{ service: 'cart' }] } };
  assert.equal(slim('run:A-1', { ...handed, firstLook: { by: 'graph' } }).metric, null);
  assert.equal(slim('run:A-1', { ...handed, firstLook: { by: 'graph', suspects: [{ service: 'cart', metric: 'cpu' }] } }).metric, 'cpu');
});

test('the slowest incident is the longest, the newest of those as long', () => {
  const runs = [team('A-1', { created: 10 * HOUR - 5 * MIN }), team('A-2', { created: 10 * HOUR - 9 * MIN }),
    team('A-3', { created: 10 * HOUR - 9 * MIN }), team('A-4', { created: 10 * HOUR - MIN })];
  assert.match(tilesOf(runs)['Incident to verdict (median)'][1], /^Slowest 9 min, A-2\. /);
});

test("the team's own culprits come before the demo shop's named as often", () => {
  const cart = (key, demo) => team(key, { verdict: { answer: 'cart', causes: [] }, demo });
  assert.deepEqual(repeatCulprits([cart('A-1', true), cart('A-2', true), cart('A-3', false), cart('A-4', false)]).map((c) => c.demo), [false, true]);
  assert.deepEqual(repeatCulprits([cart('A-3', false), cart('A-4', false), cart('A-1', true), cart('A-2', true)]).map((c) => c.demo), [false, true]);
});
