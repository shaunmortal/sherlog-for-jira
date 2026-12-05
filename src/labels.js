// The label names on the series the settings' queries read, for the settings page's service-label picker: one
// Prometheus GET /api/v1/labels for the series of the metrics the queries name, over the last hour, through the same
// authenticated fetch as the connection test. Best effort: a store that cannot say gives no labels, and the admin
// types the label instead.
import { METRICS, isLabelName } from './settings.js';

const LOOK_BACK_SECONDS = 3600;
const MAX_LABELS = 200; // a picker's worth; the admin can still type any other
// PromQL words that look like metric names but are not: binary operators and modifiers, and the special numbers
const KEYWORDS = new Set(['and', 'or', 'unless', 'bool', 'offset', 'atan2', 'group_left', 'group_right', 'inf', 'nan']);
const STRINGS = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`/g;
// label matchers, ranges and subqueries, and the label lists of by, without, on, ignoring and group_left/right
const NOT_METRICS = /\{[^}]*\}|\[[^\]]*\]|\b(?:by|without|on|ignoring|group_left|group_right)\s*\([^)]*\)/g;
// a name not inside a number (1e3, 0x1f) and not called as a function
const NAME = /(?<![\w.:])[a-zA-Z_:][\w:]*(?![\w:]|\s*\()/g;

/** The metric names a PromQL query reads, in order, once each. */
export function metricNamesOf(promql) {
  const names = String(promql).replace(STRINGS, '""').replace(NOT_METRICS, ' ').match(NAME) ?? [];
  return [...new Set(names.filter((n) => !KEYWORDS.has(n.toLowerCase())))];
}

/** The store's URL for the label names on the series of `metrics` (every series without any) from `start` to `end`. */
export function labelsUrl(url, metrics, start, end) {
  const params = new URLSearchParams([['start', String(Math.floor(start))], ['end', String(Math.floor(end))],
    ...metrics.map((m) => ['match[]', m])]);
  return `${url}/api/v1/labels?${params}`;
}

/** From a labels answer: the names a query can group by, sorted; Prometheus's own (__name__) left out. Throws on
    anything but a successful list. */
export function labelNamesOf(answer) {
  if (answer?.status !== 'success' || !Array.isArray(answer.data)) throw new Error('expected a successful labels answer, a list of names');
  return [...new Set(answer.data.filter((n) => isLabelName(n) && !n.startsWith('__')))].sort().slice(0, MAX_LABELS);
}

/** The label names on the series the four `queries` read in the hour before `now` (unix seconds); `get(url)` is the
    store's GET. Never throws: [] when the store cannot say. */
export async function storeLabels(url, queries, now, get) {
  const metrics = [...new Set(METRICS.flatMap((m) => metricNamesOf(queries[m])))].sort();
  try {
    return labelNamesOf(await get(labelsUrl(url, metrics, now - LOOK_BACK_SECONDS, now)));
  } catch (err) {
    console.log('sherlog store labels not read, so the admin types the service label', err?.message ?? err);
    return [];
  }
}
