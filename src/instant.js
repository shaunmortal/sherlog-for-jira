// One instant query against the store the admin approved (Prometheus GET /api/v1/query), for what Sherlog reads there
// beside the 10 minutes of metrics: who calls whom (src/callgraph.js) and what was deployed (src/deploys.js).

/** The instant vector `promql` gives at `at` (unix seconds): [{metric, value: [t, "v"]}, ...]. `get(url)` is the
    store's GET; anything but a successful vector answer throws. */
export async function instantVector(url, promql, at, get) {
  const answer = await get(`${url}/api/v1/query?${new URLSearchParams({ query: promql, time: at.toFixed(3) })}`);
  if (answer?.status !== 'success' || answer.data?.resultType !== 'vector' || !Array.isArray(answer.data.result)) {
    throw new Error('expected a successful query answer with resultType "vector"');
  }
  return answer.data.result;
}
