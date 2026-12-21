// Resolver answers shaped as src/index.js returns them, shared by the rendered UI tests (test/ui-render.js re-exports
// them) and the browser checks (test/e2e/). Not a test file itself.

const NOW = Date.now();
const SAMPLE_READING = [2, 2.08, 2.06, 2, 2.06, 2, 2.02, 2.06, 2.04, 2.02, 2, 2.02, 1.96, 2.04, 1.88, 2.1, 2, 42.1, 402, 402, 402,
  402, 402, 402];

/** 'get' on a finished run of the sample outage, as the queue consumer saves it (src/run.js runLocal, then runJob):
    the no-AI first look, the verdict as summarizeVerdict keeps it, the trail as trailOf keeps it and the charted
    reading. The numbers, the blast radius and the reasons are what the engine gives on src/samples/checkout-outage.js. */
export const DONE = {
  kind: 'sample', phase: 'done', requestId: `${NOW - 70_000}-k3j9x2`, by: 'person', updatedAt: NOW - 5_000, commented: true,
  firstLook: { by: 'graph', suspects: [
    { service: 'cache', metric: 'latency_ms', normal: 2.03, now: 402 },
    { service: 'cart', metric: 'latency_ms', normal: 12.1, now: 414 },
    { service: 'checkout', metric: 'latency_ms', normal: 143, now: 553 },
  ] },
  verdict: {
    answer: 'cache',
    ticket_note: 'Cache latency rose from about 2 ms to 402 ms ten seconds before the alarm; cart, checkout and frontend slowed because they wait on it.',
    customer_update: 'Checkout was slow for some customers for about ten minutes while our cache service was slow.',
    update_flags: ['mentions cache, also an internal service name'],
    why_not: { cart: 'it calls cache, so its latency_ms can come from cache', checkout: 'it calls cache (through cart), so its latency_ms can come from cache' },
    route: ['claude-haiku-5-5'], model: 'claude-haiku-5-5',
    causes: [
      { service: 'cache', fault: 'latency', confidence: 0.9, reason: 'Its latency jumped from about 2 ms to 402 ms ten seconds before the alarm, and every slow service calls it.',
        verified: true, evidence: ['c1', 'c2'], verify_note: 'c1, c2 show cache abnormal' },
      { service: 'cart', fault: 'latency', confidence: 0.3, reason: 'Slow too, but only after cache.', verified: true, evidence: ['c3'], verify_note: 'c3 shows cart abnormal' },
    ],
    blast: { abnormal: ['cart', 'cache', 'checkout', 'frontend'], explained: ['cart', 'cache', 'checkout', 'frontend'] },
  },
  handoffs: [],
  trail: [
    { id: 'c1', call: 'top_anomalies()', saw: 'cart       latency_ms  z=+200.0   normal 12.12 -> now 413.6' },
    { id: 'c2', call: 'get_metric(cache, latency_ms)', saw: 'normal 2.03 ± 2; now 402; z over the alarm window +200.0; abnormal since t-10s' },
    { id: 'c3', call: 'get_dependencies(cart)', saw: 'cart (latency_ms z=+200.0)' },
  ],
  reading: { service: 'cache', metric: 'latency_ms', normal: 2.03, now: 402, nowPoint: 19, before: SAMPLE_READING },
};

const omit = (o, ...keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

/** A hand-over: the engine answers nothing when the first suspect is under 80% sure (src/engine/tools.js), and then
    adds no blast radius and no reasons (src/engine/agent.js), and no reading is charted. */
export const HANDED = {
  ...omit(DONE, 'reading'),
  verdict: { ...omit(DONE.verdict, 'why_not', 'blast'), answer: null, escalation: 'confidence 70% is below 80%',
    causes: [{ ...DONE.verdict.causes[0], confidence: 0.7 }] },
};

/** While Claude works: the progress runLocal saves, with the first look and the trail so far. */
export const RUNNING = {
  kind: 'sample', phase: 'investigating', requestId: DONE.requestId, by: 'person', updatedAt: NOW - 2_000,
  firstLook: DONE.firstLook, handoffs: [], trail: DONE.trail.slice(0, 2),
};

/** A run that ended in an error, as runJob saves it. */
export const FAILED = {
  kind: 'upload', phase: 'failed', requestId: DONE.requestId, by: 'automation', updatedAt: NOW - 5_000,
  error: 'No alarm fired in this telemetry, so there is nothing to investigate.',
};

/** A finished run from the team's own monitoring (src/run.js runStore), checked twice: the loop's next steps, a
    rollback, its fix check and the review, are still to do. */
export const FROM_MONITORING = {
  kind: 'monitoring', phase: 'done', demo: false, end: Math.floor(NOW / 1000) - 600, requestId: `${NOW - 90_000}-m2q8w1`,
  by: 'automation', updatedAt: NOW - 30_000, commented: true,
  firstLook: { by: 'graph', suspects: [{ service: 'payment', metric: 'error_rate', normal: 0.002, now: 0.31 }] },
  verdict: {
    answer: 'payment', ticket_note: 'Payment errors rose from 0.2% to 31%; checkout and frontend failed with it.',
    customer_update: 'Some orders failed to complete. Please try again.', update_flags: [],
    why_not: { checkout: 'it calls payment, so its error_rate can come from payment' },
    route: ['claude-haiku-5-5', 'claude-opus-5-5'], model: 'claude-opus-5-5',
    causes: [{ service: 'payment', fault: 'errors', confidence: 0.9, reason: 'Its error rate went from 0.2% to 31% first.',
      verified: true, evidence: ['c2'], verify_note: 'c2 shows payment abnormal' }],
    blast: { abnormal: ['payment', 'checkout', 'frontend'], explained: ['payment', 'checkout', 'frontend'] },
  },
  handoffs: [{ from: 'claude-haiku-5-5', to: 'claude-opus-5-5', reason: 'payment would explain more of the outage than checkout' }],
  trail: [
    { id: 'c1', call: 'top_anomalies()', saw: 'payment    error_rate  z=+41.0   normal 0.002 -> now 0.31' },
    { id: 'c2', call: 'get_metric(payment, error_rate)', saw: 'normal 0.002 ± 0.001; now 0.31; z over the alarm window +41.0; abnormal since t-20s' },
  ],
  reading: { service: 'payment', metric: 'error_rate', normal: 0.002, now: 0.31, nowPoint: 19,
    before: [...Array(19).fill(0.002), 0.31, 0.31, 0.31, 0.31, 0.31] },
};

/** The same, where the store also saw payment deployed 6 minutes before the outage began (src/deploys.js, deployOf). */
export const DEPLOYED = {
  ...FROM_MONITORING,
  deploy: { service: 'payment', began: FROM_MONITORING.end - 300, at: FROM_MONITORING.end - 300 - 6 * 60, replicaset: 'payment-7c9d8f6b5d', namespace: 'shop' },
};

/** A run from monitoring, with the site's "nothing stands out" setting on, that ended there (src/run.js runLocal): no
    verdict but why, and the no-AI first look kept. */
export const QUIET = {
  kind: 'monitoring', phase: 'done', demo: false, end: FROM_MONITORING.end, requestId: `${NOW - 40_000}-q7n2z5`, by: 'automation',
  updatedAt: NOW - 20_000, commented: true,
  firstLook: { by: 'graph', suspects: [{ service: 'cart', metric: 'cpu_pct', normal: 30, now: 39.3 }] },
  verdict: { causes: [], nothing: { why: 'weak', service: 'cart', metric: 'cpu_pct', z: 6.2 } },
};

/** What the issue panel asks for as it opens, answered as for an issue Sherlog has not investigated. */
export const PANEL_OPENS = {
  get: null, history: [], attachments: [], 'source:status': { connected: false, demo: false, auto: true }, realIncident: { real: false },
};
