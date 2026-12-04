// Fake store answers for the tests of what Sherlog reads beside the 10 minutes of metrics: who calls whom
// (src/callgraph.js) and what was deployed (src/deploys.js). Not a test file itself.
import { readFileSync } from 'node:fs';
import { CALLS } from '../src/engine/incident.js';

export const parity = JSON.parse(readFileSync(new URL('./fixtures/engine-parity.json', import.meta.url), 'utf8'));
export const DEMO = parity.stores['demo-store']; // the demo shop with email failing; the alarm fires at tick 87
export const DEMO_ALARM = parity.incidents['demo-store'].alarm;
export const QUERIES = DEMO.queries;

export const clock = () => { let t = 0; return { now: () => t, sleep: async (ms) => { t += ms; } }; };

/** An instant-query answer: one sample per [labels, value]. */
export const vector = (rows) => ({ status: 'success', data: { resultType: 'vector', result: rows.map(([metric, value]) => ({ metric, value: [0, String(value)] })) } });

/** The shop's call graph as an OpenTelemetry or Tempo service graph holds it, the "user" node in front. */
export const SHOP_EDGES = [[{ client: 'user', server: 'frontend' }, 12],
  ...Object.entries(CALLS).flatMap(([client, callees]) => callees.map((server) => [{ client, server, connection_type: '' }, 40]))];

/** The answers of the recorded 10 minutes, by query. */
export const recorded = (store) => async (url) => store.answers[new URL(url).searchParams.get('query')];

/** A store's answers built from a document's 120 readings ending at `end`, as Prometheus would give them. */
export function answersFrom(doc, end) {
  const at = (k) => end - (119 - k) * 5;
  return async (url) => {
    const metric = new URL(url).searchParams.get('query').replace('sherlog_demo_', '');
    return { status: 'success', data: { resultType: 'matrix', result: Object.entries(doc.series).filter(([, m]) => metric in m).map(([service, m]) => ({
      metric: { service }, values: [[at(-1), String(m[metric][0])], ...m[metric].map((v, k) => [at(k), String(v)]), [at(120), String(m[metric][119])]] })) } };
  };
}

/** A store's GET: `range(url)` answers the 10 minutes of metrics, `instant(promql, time)` every instant query (each
    one is noted in `asked`); the alerts API is not there. */
export const storeGet = (range, instant, asked = []) => async (url) => {
  const { pathname, searchParams } = new URL(url);
  if (pathname.endsWith('/api/v1/query_range')) return range(url);
  if (!pathname.endsWith('/api/v1/query')) throw new Error(`404 for ${pathname}`);
  const query = searchParams.get('query');
  asked.push({ query, time: Number(searchParams.get('time')) });
  return instant(query, Number(searchParams.get('time')));
};

const toolCall = (name, args) => ({ id: `t${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });

/** A model that reads one metric of `service` (and whatever `also` asks), then names it; the stronger model, when the
    first answer does not stand, does the same afresh. `requests` keeps what was sent. */
export function answering(service, metric = 'latency_ms', { also = [], requests = [] } = {}) {
  const script = () => [[toolCall('get_metric', { service, metric }), ...also.map(([name, args]) => toolCall(name, args))],
    [toolCall('submit_ranking', { causes: [{ service, fault_type: 'latency', reason: 'r', confidence: 0.9, evidence: ['c1'] }], ticket_note: 'n', customer_update: 'u' })]];
  const scripts = new Map();
  return async (request) => {
    requests.push(request);
    if (!scripts.has(request.model)) scripts.set(request.model, script());
    return { choices: [{ finish_reason: 'tool_use', message: { role: 'assistant', content: '', tool_calls: scripts.get(request.model).shift() } }] };
  };
}
