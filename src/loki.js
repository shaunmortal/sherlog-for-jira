// The team's logs beside its metrics, from Grafana Loki: the WARN and ERROR lines of each service read, in the 10
// minutes read and up to the moment the agent's tools read to (its alarm + 4 ticks, src/engine/incident.js), as the
// document's `logs`. Each line is put where the engine of record's converter puts it (scripts/benchmark/adapter.py
// log_lines): at tick floor((t - tick 0's time) / 5 s), its whitespace flattened, at most 500 characters, its level
// by the same rule (levelOf), WARN and ERROR only. Lines after that moment are not read: the logs tool never shows
// them (src/engine/tools.js getLogs). Best effort, at the caller: a Loki that fails leaves the run on metrics
// (src/run.js), saying so.
//
// Grafana Loki's HTTP API (https://grafana.com/docs/loki/latest/reference/loki-http-api/, "Query logs within a range
// of time"):
//   GET /loki/api/v1/query_range?query=<LogQL>&start=<ns>&end=<ns>&limit=<n>&direction=backward
//   start: "Loki returns results with timestamp greater or equal to this value"; end: "Loki returns results with
//   timestamp lower than this value"; limit: "The max number of entries to return" (default 100); direction
//   forward or backward (the default: the newest first). A log query (not a metric one) answers:
//   {"status": "success", "data": {"resultType": "streams", "result": [
//     {"stream": {"<label>": "<value>", ...}, "values": [["<nanosecond unix epoch>", "<log line>"], ...]}, ...]}}
// One query a service, its newest PER_SERVICE_LINES lines; then the newest MAX_LINES of all. Neither cap is reached
// on any of the 252 RCAEval RE2 outages read this way, which hold at most 373 such lines a service and 612 in all up
// to that moment (test/eval-app-logs.test.js).
import { MAX_LOG_CHARS, TICK_SECONDS, WINDOW_TICKS } from './engine/incident.js';

export const PER_SERVICE_LINES = 500; // Loki's `limit`, within its default max_entries_limit_per_query of 5000
export const MAX_LINES = 1000;
export const LOGS_BUDGET_MS = 2 * 60 * 1000; // for every service's query: a slower Loki is given up on
export const TEST_SERVICES = 3; // the settings page's test reads this many, inside a resolver's 25 s
/** The logs tool shows a service's newest this many WARN and ERROR lines (src/engine/tools.js LOG_LINES_SHOWN, held
    to it by test/loki.test.js: the panel's bundle reads this file and not the engine's tools). */
export const SHOWN_BY_THE_TOOL = 12;
const TICK_NS = BigInt(TICK_SECONDS) * 1_000_000_000n;
const LEVEL_LABELS = ['level', 'detected_level']; // a stated level, as promtail, Alloy or Loki 3 itself add it

// the engine of record's level rule (adapter.py level_of), with Python's Unicode \b, \s and str.split()
const WORD = '[\\p{L}\\p{N}_]';
const SPACE = '[\\t-\\r\\x1c- \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
const NOT_SPACE = SPACE.replace('[', '[^');
const LEVEL = `(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL)(?!${WORD})`;
const LEVEL_FIELD = new RegExp(`(?<!${WORD})(?:level|severity)["']?${SPACE}*[=:]${SPACE}*["']?([A-Za-z]+)`, 'iu');
const LEVEL_AFTER_TIME = new RegExp(`^${NOT_SPACE}+${SPACE}+${NOT_SPACE}+${SPACE}+${LEVEL}`, 'u');
const LEVEL_FIRST = new RegExp(`^\\[?${LEVEL}`, 'u');
const ERROR_WORDS = new RegExp(`(?<!${WORD})(exception|error|fatal|panic)(?!${WORD})`, 'iu');
const WARN_WORDS = new RegExp(`(?<!${WORD})(fail|failed|failure|timeout|timed out|refused|unavailable|retrying)(?!${WORD})`, 'iu');
const SPACES = new RegExp(`${SPACE}+`, 'u');
const ERROR_NAMES = ['ERROR', 'ERR', 'FATAL', 'SEVERE', 'CRITICAL', 'CRIT'];
const WARN_NAMES = ['WARN', 'WARNING'];
const KNOWN_NAMES = [...ERROR_NAMES, ...WARN_NAMES, 'INFO', 'DEBUG', 'TRACE', 'NOTICE'];

/** INFO, WARN or ERROR for a level as a line or a label states it. */
const stated = (word) => {
  const name = word.toUpperCase();
  return ERROR_NAMES.includes(name) ? 'ERROR' : WARN_NAMES.includes(name) ? 'WARN' : 'INFO';
};

/** INFO, WARN or ERROR: the level a line states (logfmt, JSON or a timestamp-then-level prefix), else a guess from
    its words, since some services log no level at all. */
export function levelOf(text) {
  const m = LEVEL_FIELD.exec(text) ?? LEVEL_AFTER_TIME.exec(text) ?? LEVEL_FIRST.exec(text);
  if (m) return stated(m[1]);
  if (ERROR_WORDS.test(text)) return 'ERROR';
  return WARN_WORDS.test(text) ? 'WARN' : 'INFO';
}

/** A line as a document keeps it: its whitespace flattened, then at most MAX_LOG_CHARS, never half a character. */
export const flat = (line) => line.split(SPACES).filter(Boolean).join(' ').slice(0, MAX_LOG_CHARS).replace(/[\ud800-\udbff]$/, '');

export function logsUrl(url, query, startNs, endNs) {
  const params = new URLSearchParams({ query, start: String(startNs), end: String(endNs), limit: String(PER_SERVICE_LINES), direction: 'backward' });
  return `${url}/loki/api/v1/query_range?${params}`;
}

/** The LogQL for one service: `$service` replaced by its name as the label holds it, inside a LogQL string. */
export const selectorFor = (template, name) => template.replaceAll('$service', () => name.replace(/[\\"]/g, '\\$&'));

/** Every entry of one query_range answer, {ns, labels, line}; refused when it is not a log query's answer. */
function entriesOf(answer) {
  const data = answer?.data ?? {};
  if (answer?.status !== 'success') throw new Error("Loki's answer is not a successful query_range answer.");
  if (data.resultType !== 'streams' || !Array.isArray(data.result)) {
    throw new Error(`The LogQL gave ${data.resultType ? `a ${data.resultType}` : 'no'} result, not log lines: use a stream selector `
      + 'and line filters, not a metric query such as rate(...).');
  }
  return data.result.flatMap((stream) => {
    if (!Array.isArray(stream?.values)) throw new Error("Loki's answer holds a stream with no values.");
    return stream.values.map((v) => {
      if (!Array.isArray(v) || typeof v[0] !== 'string' || !/^\d{1,20}$/.test(v[0]) || typeof v[1] !== 'string') {
        throw new Error("Loki's answer holds an entry that is not a [timestamp, line] pair.");
      }
      return { ns: BigInt(v[0]), labels: stream.stream ?? {}, line: v[1] };
    });
  });
}

const byTime = (a, b) => (a.ns < b.ns ? -1 : a.ns > b.ns ? 1 : 0);
/** The level a stream's label states, when it is one a level can be; else the line's own. */
const levelOfLine = (labels, text) => {
  const said = LEVEL_LABELS.map((key) => labels[key]).find((v) => typeof v === 'string' && KNOWN_NAMES.includes(v.toUpperCase()));
  return said ? stated(said) : levelOf(text);
};

/** The `logs` of a sherlog-incident/1 document for the 10 minutes ending at `end` (unix seconds), up to tick `now`:
    the WARN and ERROR lines Loki holds for each of `services`, oldest first, each the service's whose query found
    it. `loki`: {url, query}; `get(url)` resolves to the parsed answer; `rename` maps the label's values to services,
    as the store's settings do. Throws on the first query that fails, or once reading takes over LOGS_BUDGET_MS. */
export const readLogs = async (...args) => (await readLogsWhole(...args)).lines;

/** `readLogs`'s lines, and of the services whose answer came back full (Loki held more lines than its limit let
    through, and the older ones were not read): `from`, the first tick each one's lines are whole from, the tick after
    its oldest line; and `cut`, those with fewer warnings and errors in the answer than the logs tool shows, so an
    older one would have been shown. */
export async function readLogsWhole(loki, services, end, now, get, { clock = Date, rename = {} } = {}) {
  const start = BigInt(Math.round((end - (WINDOW_TICKS - 1) * TICK_SECONDS) * 1000)) * 1_000_000n; // tick 0's time
  const stop = start + BigInt(now + 1) * TICK_NS;
  const began = clock.now();
  let lines = [];
  let cut = [];
  let from = {};
  for (const [read, service] of services.entries()) {
    if (clock.now() - began > LOGS_BUDGET_MS) {
      throw new Error(`Loki took over ${LOGS_BUDGET_MS / 60_000} minutes for the first ${read} of ${services.length} services, so it was given up on.`);
    }
    const name = Object.keys(rename).find((raw) => rename[raw] === service) ?? service;
    const entries = entriesOf(await get(logsUrl(loki.url, selectorFor(loki.query, name), start, stop)));
    const mine = entries.filter((e) => e.ns >= start && e.ns < stop).map((e) => {
      const text = flat(e.line);
      return { ns: e.ns, service, level: levelOfLine(e.labels, text), text };
    }).filter((l) => l.text && l.level !== 'INFO').toSorted(byTime).slice(-PER_SERVICE_LINES);
    if (entries.length >= PER_SERVICE_LINES) {
      const oldest = entries.reduce((ns, e) => (e.ns < ns ? e.ns : ns), entries[0].ns);
      from = { ...from, [service]: Math.max(0, Number((oldest - start) / TICK_NS) + 1) };
      if (mine.length < SHOWN_BY_THE_TOOL) cut = [...cut, service];
    }
    lines = [...lines, ...mine];
  }
  return { cut, from, lines: lines.toSorted(byTime).slice(-MAX_LINES).map(({ ns, service, level, text }) => ({ tick: Number((ns - start) / TICK_NS), service, level, text })) };
}

/** For the settings page's Test connection: the lines of the last 10 minutes of the first TEST_SERVICES services,
    {lines, services}, or {error}. */
export async function checkLogs(loki, services, now, get, rename = {}) {
  const read = services.slice(0, TEST_SERVICES);
  try {
    return { lines: (await readLogs(loki, read, now, WINDOW_TICKS - 1, get, { rename })).length, services: read };
  } catch (err) {
    return { error: err.message };
  }
}

const services = (n) => `${n} ${n === 1 ? 'service' : 'services'}`;

/** For the comment, the panel and Rovo: what a run from monitoring read of the logs (src/run.js), or null when no Loki
    is set. */
export function logsLine(logs) {
  if (!logs) return null;
  if (!logs.read) return `not read, so this verdict rests on the metrics alone. ${logs.why}`;
  const named = (list) => `${list[0]}${list.length > 1 ? ` and ${services(list.length - 1).replace(' ', ' more ')}` : ''}`;
  const narrow = ': narrow the LogQL, with a level filter, to read them.';
  const cut = logs.cut?.length ? ` It gave only the newest ${PER_SERVICE_LINES} lines of ${named(logs.cut)}, so older ones were not read and an error `
    + `there would not show${narrow}` : '';
  // a log is evidence only against healthy minutes that were read (src/engine/tools.js logsShow)
  const unbased = logs.unbased?.length ? ` Its newest ${PER_SERVICE_LINES} lines of ${named(logs.unbased)} begin after the healthy minutes, so they `
    + `are not counted as evidence${cut ? '.' : narrow}` : '';
  if (!logs.lines) return `read from Loki, with no warning or error line ${cut ? 'in what it gave.' : 'from any service up to just after the alarm.'}${cut}${unbased}`;
  const lines = logs.lines === 1 ? '1 warning or error line' : `${logs.lines} warning and error lines`;
  return `${lines} from ${services(logs.services)}, read from Loki up to just after the alarm, for Claude beside the metrics.${cut}${unbased}`;
}
