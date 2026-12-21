// Reading a team's logs from Grafana Loki (src/loki.js): the query_range requests, real-shaped `streams` answers
// mapped into a document's `logs`, the caps, the refusals, and the level rule against the engine of record's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOGS_BUDGET_MS, MAX_LINES, PER_SERVICE_LINES, TEST_SERVICES, checkLogs, flat, levelOf, logsLine, readLogs, readLogsWhole, selectorFor, SHOWN_BY_THE_TOOL } from '../src/loki.js';
import { LOG_LINES_SHOWN } from '../src/engine/tools.js';
import { readDoc } from '../src/engine/incident.js';
import { re2Docs } from '../eval/re2-docs.mjs';

const END = 1_765_000_000;
const TICK0_MS = (END - 595) * 1000;
const LOKI = { url: 'https://logs.example.com', query: '{service_name="$service"} |~ "(?i)err|warn"' };
/** Nanoseconds since the epoch, as Loki writes them: `ms` milliseconds into tick `tick` of the 10 minutes. */
const at = (tick, ms = 0) => String(BigInt(TICK0_MS + tick * 5000 + ms) * 1_000_000n);
const streams = (result) => ({ status: 'success', data: { resultType: 'streams', result, stats: {} } });
/** A Loki answering each service from `by`, noting every URL asked. */
const loki = (by, asked = []) => async (url) => {
  asked.push(new URL(url));
  const service = new URL(url).searchParams.get('query').match(/service_name="([^"]*)"/)[1];
  return streams(by[service] ?? []);
};

test("Loki is asked once a service for the 10 minutes up to the cut-off, the newest first, by the admin's LogQL", async () => {
  const asked = [];
  await readLogs(LOKI, ['api', 'db'], END, 64, loki({}, asked), { rename: { 'db-primary': 'db' } });
  assert.deepEqual(asked.map((u) => u.origin + u.pathname), Array(2).fill('https://logs.example.com/loki/api/v1/query_range'));
  // db is asked for by the name the label holds, through the store's rename
  assert.deepEqual(asked.map((u) => u.searchParams.get('query')), ['{service_name="api"} |~ "(?i)err|warn"', '{service_name="db-primary"} |~ "(?i)err|warn"']);
  const p = asked[0].searchParams;
  assert.equal(p.get('start'), at(0)); // tick 0 of the 10 minutes, inclusive
  assert.equal(p.get('end'), at(65)); // up to the end of tick 64, the cut-off: Loki's end is exclusive
  assert.deepEqual([p.get('limit'), p.get('direction')], [String(PER_SERVICE_LINES), 'backward']);
  // a name is put inside the LogQL string as a string, never read as a replacement pattern
  assert.equal(selectorFor('{app="$service"} != "$service"', 'a"b\\c$&'), '{app="a\\"b\\\\c$&"} != "a\\"b\\\\c$&"');
});

test("a real-shaped answer becomes the document's logs: tick from the time, oldest first, the level stated by the line or its label, WARN and ERROR only", async () => {
  const by = {
    api: [
      { stream: { service_name: 'api', detected_level: 'warn', pod: 'api-1' }, values: [[at(12, 300), 'slow request to db'], [at(3), 'took 2s']] },
      { stream: { service_name: 'api', detected_level: 'unknown' }, values: [[at(40), 'level=info msg="retrying"'], [at(41, 10), 'ERROR   payment\n\tfailed: Connection refused']] },
      { stream: { service_name: 'api', level: 'INFO' }, values: [[at(20), 'error budget report']] }, // stated INFO: left out
    ],
    db: [{ stream: { service_name: 'db' }, values: [[at(12, 299), '2024-01-18 22:16:00.437 WARN 8 --- pool exhausted']] }],
  };
  const lines = await readLogs(LOKI, ['api', 'db'], END, 64, loki(by));
  assert.deepEqual(lines, [
    { tick: 3, service: 'api', level: 'WARN', text: 'took 2s' },
    { tick: 12, service: 'db', level: 'WARN', text: '2024-01-18 22:16:00.437 WARN 8 --- pool exhausted' },
    { tick: 12, service: 'api', level: 'WARN', text: 'slow request to db' },
    { tick: 41, service: 'api', level: 'ERROR', text: 'ERROR payment failed: Connection refused' },
  ]);
  // what the engine then reads: the logs tool's lines, each about the service it names
  const doc = { format: 'sherlog-incident/1', tick_seconds: 5, calls: { api: ['db'], db: [] },
    series: { api: { latency_ms: Array(120).fill(20) }, db: { latency_ms: Array(120).fill(5) } }, metrics: ['latency_ms'], logs: lines };
  assert.deepEqual(readDoc(doc).logs.map((l) => l.about), ['api', 'db', 'db', 'api']);
});

test('an empty answer, and a service with no lines, give none', async () => {
  assert.deepEqual(await readLogs(LOKI, ['api', 'db'], END, 119, loki({ api: [{ stream: { service_name: 'api' }, values: [] }] })), []);
  assert.deepEqual(await readLogs(LOKI, [], END, 119, loki({})), []);
});

test("an answer that is not a log query's is refused with what to fix", async () => {
  const refused = async (answer, words) => assert.rejects(readLogs(LOKI, ['api'], END, 119, async () => answer), words);
  await refused({ status: 'error', errorType: 'bad_data', error: 'parse error' }, /^Error: Loki's answer is not a successful query_range answer\.$/);
  await refused(null, /not a successful query_range answer/);
  await refused({ status: 'success', data: { resultType: 'matrix', result: [] } },
    /^Error: The LogQL gave a matrix result, not log lines: use a stream selector and line filters, not a metric query such as rate\(\.\.\.\)\.$/);
  await refused({ status: 'success', data: { resultType: 'streams', result: {} } }, /The LogQL gave a streams result, not log lines/);
  await refused({ status: 'success', data: {} }, /The LogQL gave no result, not log lines/);
  await refused(streams([{ stream: {} }]), /a stream with no values/);
  for (const value of [[Number(at(1)), 'x'], [at(1)], ['17e17', 'x'], 'line', [at(1), { msg: 'x' }]]) {
    await refused(streams([{ stream: {}, values: [value] }]), /an entry that is not a \[timestamp, line\] pair/);
  }
});

test('a huge answer is capped: the newest lines of each service, the newest of all, each at most 500 characters', async () => {
  const PER_TICK = 20;
  const many = (service, n, tick0) => [{ stream: { service_name: service },
    values: Array.from({ length: n }, (_, i) => [at(tick0 + Math.floor(i / PER_TICK), i % PER_TICK), `error ${service} ${i}`]) }];
  // more than Loki was asked for, as a misbehaving proxy might send; a's lines come first, then b's, then c's
  const by = { a: many('a', PER_SERVICE_LINES + 200, 0), b: many('b', 400, 35), c: many('c', 400, 55) };
  const lines = await readLogs(LOKI, ['a', 'b', 'c'], END, 119, loki(by));
  assert.equal(lines.length, MAX_LINES);
  const count = (s) => lines.filter((l) => l.service === s).length;
  // a kept its newest 500 and lost its oldest 200 of those to the overall cap; b and c are newer, so kept whole
  assert.deepEqual([count('a'), count('b'), count('c')], [MAX_LINES - 800, 400, 400]);
  assert.equal(lines.find((l) => l.service === 'a').text, `error a ${PER_SERVICE_LINES + 200 - (MAX_LINES - 800)}`);
  assert.deepEqual(lines.map((l) => l.tick), [...lines.map((l) => l.tick)].sort((x, y) => x - y));
  const long = await readLogs(LOKI, ['a'], END, 119, loki({ a: [{ stream: {}, values: [[at(1), `ERROR ${'x'.repeat(600)}`], [at(2), `ERROR ${'x'.repeat(493)}😀`]] }] }));
  assert.deepEqual(long.map((l) => l.text.length), [500, 499]); // never half an emoji
  assert.equal(flat('  a   b\u001f\nc  '), 'a b c'); // Python's whitespace, as str.split() takes it
});

test("a service whose answer came back full is named: Loki held more, and the older lines were not read", async () => {
  // payment logs so many lines the LogQL lets through (err=null, timeout=30s) that its newest 500 hold no error: the
  // 40 ERROR lines of the outage's first seconds are older, and Loki's limit cut them off
  const chatty = Array.from({ length: PER_SERVICE_LINES }, (_, i) => [at(60 + Math.floor(i / 50), i % 50), `level=info msg="request done" err=null timeout=30s n=${i}`]);
  const by = { payment: [{ stream: { service_name: 'payment' }, values: chatty }], cart: [{ stream: {}, values: [[at(64), 'ERROR rpc payment.Charge failed']] }] };
  const whole = await readLogsWhole(LOKI, ['payment', 'cart'], END, 70, loki(by));
  assert.deepEqual([whole.lines.length, whole.cut], [1, ['payment']]);
  assert.deepEqual(await readLogs(LOKI, ['payment', 'cart'], END, 70, loki(by)), whole.lines);
  assert.deepEqual((await readLogsWhole(LOKI, ['cart'], END, 70, loki(by))).cut, []);
  // a full answer that holds as many warnings and errors as the logs tool shows changes nothing it would show
  const loud = Array.from({ length: PER_SERVICE_LINES }, (_, i) => [at(60 + Math.floor(i / 50), i % 50), i < SHOWN_BY_THE_TOOL ? 'ERROR pool exhausted' : 'level=info err=null']);
  assert.deepEqual((await readLogsWhole(LOKI, ['payment'], END, 70, loki({ payment: [{ stream: {}, values: loud }] }))).cut, []);
  assert.equal(SHOWN_BY_THE_TOOL, LOG_LINES_SHOWN);
  assert.equal(logsLine({ read: true, lines: 0, services: 0, cut: ['payment'] }),
    `read from Loki, with no warning or error line in what it gave. It gave only the newest ${PER_SERVICE_LINES} lines of payment, so older ones were not read and an error there would not show: narrow the LogQL, with a level filter, to read them.`);
  assert.equal(logsLine({ read: true, lines: 7, services: 2, cut: ['payment', 'cart', 'db'] }),
    `7 warning and error lines from 2 services, read from Loki up to just after the alarm, for Claude beside the metrics. It gave only the newest ${PER_SERVICE_LINES} lines of payment and 2 more services, so older ones were not read and an error there would not show: narrow the LogQL, with a level filter, to read them.`);
});

test("a full answer says from which tick the service's lines are whole: the tick after its oldest line", async () => {
  // payment's newest 500 lines begin in tick 60, so tick 60 may hold more than was read; cart's answer is whole
  const chatty = Array.from({ length: PER_SERVICE_LINES }, (_, i) => [at(60 + Math.floor(i / 50), i % 50), `level=info msg="request done" n=${i}`]);
  const by = { payment: [{ stream: {}, values: chatty }], cart: [{ stream: {}, values: [[at(64), 'ERROR rpc payment.Charge failed']] }] };
  assert.deepEqual((await readLogsWhole(LOKI, ['payment', 'cart'], END, 70, loki(by))).from, { payment: 61 });
  assert.deepEqual((await readLogsWhole(LOKI, ['cart'], END, 70, loki(by))).from, {});
  // the run says whose lines begin after the healthy minutes: a log is evidence only against healthy minutes that were read
  assert.equal(logsLine({ read: true, lines: 30, services: 2, unbased: ['payment'] }),
    `30 warning and error lines from 2 services, read from Loki up to just after the alarm, for Claude beside the metrics. Its newest ${PER_SERVICE_LINES} lines of payment begin after the healthy minutes, so they are not counted as evidence: narrow the LogQL, with a level filter, to read them.`);
  assert.equal(logsLine({ read: true, lines: 2, services: 1, cut: ['payment'], unbased: ['payment', 'cart'] }),
    `2 warning and error lines from 1 service, read from Loki up to just after the alarm, for Claude beside the metrics. It gave only the newest ${PER_SERVICE_LINES} lines of payment, so older ones were not read and an error there would not show: narrow the LogQL, with a level filter, to read them. Its newest ${PER_SERVICE_LINES} lines of payment and 1 more service begin after the healthy minutes, so they are not counted as evidence.`);
});

test("lines outside the 10 minutes, or after the cut-off, are left out even when Loki sends them", async () => {
  const values = [[String(BigInt(TICK0_MS) * 1_000_000n - 1n), 'error before'], [at(0), 'error first'], [at(64, 4999), 'error last'],
    [at(65), 'error after the cut-off']];
  const lines = await readLogs(LOKI, ['api'], END, 64, loki({ api: [{ stream: {}, values }] }));
  assert.deepEqual(lines.map((l) => [l.tick, l.text]), [[0, 'error first'], [64, 'error last']]);
});

test('a Loki slower than the budget is given up on, so the run goes on in time', async () => {
  let now = 0;
  const slow = async () => { now += LOGS_BUDGET_MS / 2 + 1; return streams([]); };
  await assert.rejects(readLogs(LOKI, ['a', 'b', 'c', 'd'], END, 119, slow, { clock: { now: () => now } }),
    /^Error: Loki took over 2 minutes for the first 2 of 4 services, so it was given up on\.$/);
});

test("Test connection reads the first few services' lines of the last 10 minutes, or says why it could not", async () => {
  const asked = [];
  const found = await checkLogs(LOKI, ['api', 'cart', 'db', 'email'], END, loki({ db: [{ stream: {}, values: [[at(119), 'ERROR down']] }] }, asked));
  assert.deepEqual(found, { lines: 1, services: ['api', 'cart', 'db'] });
  assert.equal(asked.length, TEST_SERVICES);
  assert.equal(asked[0].searchParams.get('end'), at(120)); // the whole 10 minutes: no alarm to cut off at
  assert.deepEqual(await checkLogs(LOKI, ['api'], END, async () => { throw new Error('Loki answered 401: check its token in Sherlog settings.'); }),
    { error: 'Loki answered 401: check its token in Sherlog settings.' });
});

test('a verdict says what was read of the logs, or that they were not read and why', () => {
  assert.equal(logsLine(undefined), null);
  assert.equal(logsLine({ read: true, lines: 42, services: 3 }), '42 warning and error lines from 3 services, read from Loki up to just after the alarm, for Claude beside the metrics.');
  assert.equal(logsLine({ read: true, lines: 1, services: 1 }), '1 warning or error line from 1 service, read from Loki up to just after the alarm, for Claude beside the metrics.');
  assert.equal(logsLine({ read: true, lines: 0, services: 0 }), 'read from Loki, with no warning or error line from any service up to just after the alarm.');
  assert.equal(logsLine({ read: false, why: 'Loki answered 503.' }), 'not read, so this verdict rests on the metrics alone. Loki answered 503.');
});

test("the level rule is the engine of record's on every one of the 55,057 log lines of the 252 RE2 outages", () => {
  const lines = Object.values(re2Docs()).flatMap((doc) => doc.logs);
  assert.equal(lines.length, 55_057);
  assert.deepEqual(lines.filter((l) => levelOf(l.text) !== l.level || flat(l.text) !== l.text), []);
  assert.deepEqual(['severity: "CRIT" x', '[WARNING] disk', 'level=err', 'it timed out', 'x Errors'].map(levelOf), ['ERROR', 'WARN', 'ERROR', 'WARN', 'INFO']);
});
