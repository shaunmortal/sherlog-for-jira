// A small client for Sherlog's public API (https://sherlog-jade.vercel.app/reference). Every call is short: long work
// on Sherlog's side is started by one call and read back by polling, so it fits Forge's time limits.

export const SHERLOG_URL = 'https://sherlog-jade.vercel.app';

export class SherlogError extends Error {}

/**
 * @param {{fetch: Function, base?: string, key?: string, site?: string}} options
 *   fetch: Forge's fetch (or any fetch); key: the partner key Sherlog trusts (a Forge variable, never in code);
 *   site: the Jira site's cloud id, so each site gets its own live-run limits.
 */
export function makeClient({ fetch, base = SHERLOG_URL, key, site }) {
  const headers = {
    'content-type': 'application/json',
    ...(key && site ? { 'x-sherlog-key': key, 'x-sherlog-site': site } : {}),
  };

  async function call(method, path, body) {
    const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      throw new SherlogError(`Sherlog answered ${res.status} with something that is not JSON.`);
    }
    if (!res.ok) {
      const detail = typeof data?.detail === 'string' ? data.detail : `Sherlog answered ${res.status}.`;
      throw new SherlogError(detail);
    }
    return data;
  }

  const q = (params) => new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();

  return {
    meta: () => call('GET', '/api/meta'),
    startDrill: (service, fault, model = 'auto') => call('POST', '/api/chaos', { service, fault, model }),
    startMoriarty: (model = 'auto') => call('POST', '/api/moriarty', { model }),
    labEvents: (lab, start) => call('GET', `/api/chaos/events?${q({ lab, start })}`),
    investigateLab: (lab) => call('POST', '/api/chaos/investigate', { lab }),
    labAgent: (lab, start) => call('GET', `/api/chaos/agent?${q({ lab, start })}`),
    judgeLab: (lab) => call('POST', '/api/chaos/judge', { lab }),
    startJob: (incident, model = 'auto') => call('POST', '/api/jobs/investigate', { incident, model }),
    jobEvents: (job, start) => call('GET', `/api/jobs/events?${q({ job, start })}`),
    sample: () => call('GET', '/static/samples/checkout-outage.json'), // a recorded outage to try, no file needed
    // the team's monitoring store: Sherlog reads the 10 minutes before `end` (unix seconds) itself
    checkSource: (source, end) => call('POST', '/api/sources/check', { source, end }),
    startSourceJob: (source, end, model = 'auto') => call('POST', '/api/jobs/investigate-source', { source, end, model }),
    demoTruth: (at) => call('GET', `/demo/prometheus/truth?${q({ at })}`),
    verifyFix: (source, end, rolledBack) => call('POST', '/api/sources/verify-fix', { source, end, rolled_back: rolledBack }),
  };
}
