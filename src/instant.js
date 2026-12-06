// One query against the store the admin approved, for what Sherlog reads there beside the 10 minutes of metrics: who
// calls whom (src/callgraph.js) and what changed a service before the outage (src/deploys.js). An instant query
// (Prometheus GET /api/v1/query), or a range query (GET /api/v1/query_range) for a change seen only as a series that
// rose or first appeared.

/** The answer's result when it is a successful one of `type`; anything else throws, naming the API asked. */
function resultOf(answer, type, api) {
  if (answer?.status !== 'success' || answer.data?.resultType !== type || !Array.isArray(answer.data.result)) {
    throw new Error(`expected a successful ${api} answer with resultType "${type}"`);
  }
  return answer.data.result;
}

/** The instant vector `promql` gives at `at` (unix seconds): [{metric, value: [t, "v"]}, ...]. `get(url)` is the
    store's GET; anything but a successful vector answer throws. */
export async function instantVector(url, promql, at, get) {
  return resultOf(await get(`${url}/api/v1/query?${new URLSearchParams({ query: promql, time: at.toFixed(3) })}`), 'vector', 'query');
}

/** The range vector `promql` gives from `start` to `end` (unix seconds) every `step` seconds:
    [{metric, values: [[t, "v"], ...]}, ...]. Anything but a successful matrix answer throws. */
export async function rangeMatrix(url, promql, start, end, step, get) {
  const params = new URLSearchParams({ query: promql, start: start.toFixed(3), end: end.toFixed(3), step: `${step}s` });
  return resultOf(await get(`${url}/api/v1/query_range?${params}`), 'matrix', 'query_range');
}
