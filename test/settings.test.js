import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { DEMO_URL, LOG_TEMPLATE, SettingsError, TEMPLATE, authHeader, cleanSettings, isIncident, problemsOf, windowEnd } from '../src/settings.js';
import { levelOf } from '../src/loki.js';

test("Sherlog's demo store needs no queries, and is said to be the demo", () => {
  assert.deepEqual(cleanSettings({ url: `${DEMO_URL}/`, auto: true }), { url: DEMO_URL, config: null, auto: true, demo: true });
});

test("a team's store needs https and a query for every metric; JSON text is accepted", () => {
  const settings = cleanSettings({ url: ' https://prom.example.com ', config: JSON.stringify(TEMPLATE), auto: false });
  assert.equal(settings.url, 'https://prom.example.com');
  assert.equal(settings.demo, false);
  assert.equal(settings.auto, false);
  assert.deepEqual(Object.keys(settings.config.queries).sort(), ['cpu_pct', 'error_rate', 'latency_ms', 'memory_mb']);
  assert.throws(() => cleanSettings({ url: 'http://prom.example.com', config: TEMPLATE }), /https/);
  assert.throws(() => cleanSettings({ url: 'https://prom.example.com', config: '{not json' }), /JSON/);
  assert.throws(() => cleanSettings({ url: 'https://prom.example.com', config: { queries: { latency_ms: 'x' } } }), /cpu_pct/);
  assert.throws(() => cleanSettings({ url: '' }), /URL/);
});

test('automatic runs are on unless turned off', () => {
  assert.equal(cleanSettings({ url: DEMO_URL }).auto, true);
});

test('"nothing stands out" is off unless turned on, and kept only when on', () => {
  assert.equal('nothingStandsOut' in cleanSettings({ url: DEMO_URL, nothingStandsOut: 'yes' }), false);
  assert.equal(cleanSettings({ url: DEMO_URL, nothingStandsOut: true }).nothingStandsOut, true);
  assert.equal(cleanSettings({ url: 'https://prom.example.com', config: TEMPLATE, nothingStandsOut: true }).nothingStandsOut, true);
});

test("the resolve gate's stricter mode is off unless turned on: each part kept only when on, as true", () => {
  assert.deepEqual(cleanSettings({ url: DEMO_URL, gateFailsClosed: true, gateSeparateDuties: 'yes' }),
    { url: DEMO_URL, config: null, auto: true, demo: true, gateFailsClosed: true });
  assert.equal(cleanSettings({ url: 'https://prom.example.com', config: TEMPLATE, gateSeparateDuties: true }).gateSeparateDuties, true);
});

test('an incident is an Incident work type or anything labelled incident', () => {
  assert.equal(isIncident({ issuetype: { name: '[System] Incident' } }), true);
  assert.equal(isIncident({ issuetype: { name: 'Bug' }, labels: ['Incident'] }), true);
  assert.equal(isIncident({ issuetype: { name: 'Story' }, labels: ['ui'] }), false);
  assert.equal(isIncident(undefined), false);
});

// the glance's display condition is a Jira expression, which Jira evaluates; this one is also JavaScript, run here on
// the issue as Jira expressions see it (issue.issueType.name, issue.labels)
const GLANCE_CONDITION = /key: sherlog-glance[\s\S]*?jiraExpression: "([^"]+)"/.exec(readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8'))?.[1];

test('the glance shows only on what Sherlog counts as an incident: its display condition and isIncident agree', () => {
  const shows = new Function('issue', `return ${GLANCE_CONDITION};`);
  const cases = [['[System] Incident', []], ['Major incident', ['p1']], ['Incidents', []], ['Bug', ['Incident']], ['Task', ['ops', 'incident']],
    ['Story', ['ui']], ['Task', []], ['Task', ['incidents']], ['Bug', ['not-incident']], ['Change', ['outage']]];
  for (const [type, labels] of cases) {
    const expected = isIncident({ issuetype: { name: type }, labels });
    assert.equal(shows({ issueType: { name: type }, labels }), expected, `${type} labelled ${labels.join(', ') || 'nothing'}`);
  }
  assert.deepEqual(cases.map(([type, labels]) => isIncident({ issuetype: { name: type }, labels })), [...Array(5).fill(true), ...Array(5).fill(false)]);
});

test('the window read for an incident that started a while ago keeps 5 healthy minutes before it', () => {
  const now = 1_800_000_000;
  assert.equal(windowEnd(0, now), undefined); // just now: the 10 minutes before now
  assert.equal(windowEnd(30, now), now - 25 * 60); // started 30 minutes ago: 5 minutes before it, 5 after
  assert.equal(windowEnd(3, now), undefined);
});

test("the starting template's error rate is 0, not missing, for a service that never answered a 5xx", () => {
  assert.match(TEMPLATE.queries.error_rate, /\bor\b.*\* 0/);
});

test('a store token is sent as a bearer token, and user:password (Grafana Cloud) as Basic auth', () => {
  assert.deepEqual(authHeader(undefined), {});
  assert.deepEqual(authHeader('abc.def'), { Authorization: 'Bearer abc.def' });
  assert.deepEqual(authHeader('123456:glc_secret'), { Authorization: `Basic ${Buffer.from('123456:glc_secret').toString('base64')}` });
});

test('each refusal names the field it is about, so the settings page shows it beside that field', () => {
  const refusal = (input) => {
    try {
      cleanSettings(input);
    } catch (err) {
      assert.ok(err instanceof SettingsError);
      return [err.field, err.message];
    }
    return null;
  };
  const url = 'https://prom.example.com';
  assert.deepEqual(refusal({ url: ' ' }), ['url', 'Give the URL of your Prometheus-compatible store, or use the demo store.']);
  assert.deepEqual(refusal({ url: 'https://user:pw@prom.example.com' }), ['url', 'The store URL must start with https:// and hold no user name or password.']);
  assert.deepEqual(refusal({ url, config: '{"queries": ' }), ['config', 'The queries are not valid JSON.']);
  assert.deepEqual(refusal({ url, config: { queries: { latency_ms: 'a', error_rate: ' ' } } }), ['queries', 'Give a PromQL query for error_rate, cpu_pct, memory_mb.']);
  assert.deepEqual(refusal({ url, config: { ...TEMPLATE, deploy_label: 'app.kubernetes.io/name' } }),
    ['deploy_label', '"deploy_label" must be a label name of kube_replicaset_labels, such as label_app_kubernetes_io_name.']);
  assert.equal(refusal({ url, config: TEMPLATE }), null);
});

test('every problem with settings as typed is given at once, by field, with the same words as the server', () => {
  assert.deepEqual(problemsOf({ url: 'http://prom.example.com', config: '{' }), {
    url: 'The store URL must start with https:// and hold no user name or password.',
    config: 'The queries are not valid JSON.',
  });
  assert.deepEqual(problemsOf({ url: '', config: { queries: {} } }), {
    url: 'Give the URL of your Prometheus-compatible store, or use the demo store.',
    queries: 'Give a PromQL query for latency_ms, error_rate, cpu_pct, memory_mb.',
  });
  assert.deepEqual(problemsOf({ url: 'https://prom.example.com', config: JSON.stringify(TEMPLATE) }), {});
  assert.deepEqual(problemsOf({ url: `${DEMO_URL}/`, config: '{' }), {}); // the demo store needs no queries
  assert.deepEqual(problemsOf(undefined), { url: 'Give the URL of your Prometheus-compatible store, or use the demo store.',
    queries: 'Give a PromQL query for latency_ms, error_rate, cpu_pct, memory_mb.' });
});

// --- the optional Loki, beside a team's store (src/loki.js) -------------------------------------------------------

const TEAM = { url: 'https://prom.example.com', config: TEMPLATE };

test("a Loki is kept only beside a team's store, with its base URL and LogQL; none without a URL, none for the demo store", () => {
  const kept = cleanSettings({ ...TEAM, lokiUrl: ' https://logs-prod-012.grafana.net/ ', lokiQuery: ` ${LOG_TEMPLATE} ` });
  assert.deepEqual(kept.loki, { url: 'https://logs-prod-012.grafana.net', query: LOG_TEMPLATE });
  assert.equal('loki' in cleanSettings({ ...TEAM, lokiUrl: '  ', lokiQuery: 'anything' }), false);
  assert.equal('loki' in cleanSettings({ ...TEAM }), false);
  assert.deepEqual(cleanSettings({ url: DEMO_URL, lokiUrl: 'https://logs.example.com', lokiQuery: LOG_TEMPLATE }), { url: DEMO_URL, config: null, auto: true, demo: true });
});

test('a Loki URL or LogQL that cannot work is refused beside its own field, in words that say what to fix', () => {
  const problems = (lokiUrl, lokiQuery = LOG_TEMPLATE) => problemsOf({ ...TEAM, config: JSON.stringify(TEMPLATE), lokiUrl, lokiQuery });
  assert.deepEqual(problems('http://logs.example.com'), { lokiUrl: 'The Loki URL must start with https:// and hold no user name or password.' });
  assert.deepEqual(problems('https://user:token@logs.example.com'), { lokiUrl: 'The Loki URL must start with https:// and hold no user name or password.' });
  assert.deepEqual(problems(`https://logs.example.com/${'x'.repeat(500)}`), { lokiUrl: 'The Loki URL must start with https:// and hold no user name or password.' });
  assert.deepEqual(problems('https://logs.example.com/loki/api/v1/query_range'), { lokiUrl: "Give Loki's base URL, without /loki/api/v1: Sherlog adds it." });
  assert.deepEqual(problems('https://logs.example.com', '{job="api"} |= "error"'),
    { lokiQuery: 'Give the LogQL with $service where each service\'s name goes, such as {service_name="$service"}.' });
  assert.deepEqual(problems('https://logs.example.com', undefined), {}); // the default LogQL
  assert.deepEqual(problems('https://logs.example.com', null),
    { lokiQuery: 'Give the LogQL with $service where each service\'s name goes, such as {service_name="$service"}.' });
  assert.deepEqual(problems('https://logs.example.com', 'rate({app="$service"}[1m])'),
    { lokiQuery: 'The LogQL must start with a stream selector in braces, such as {service_name="$service"}.' });
  assert.deepEqual(problems('https://logs.example.com', `{app="$service"} |= "${'x'.repeat(1000)}"`), { lokiQuery: 'The LogQL must be at most 1000 characters.' });
  assert.deepEqual(problems('https://logs.example.com/loki-gateway', '{app="$service"}'), {}); // a base path of its own is fine
  // with the store's own problems, all at once; the demo store has no Loki to check
  assert.deepEqual(Object.keys(problemsOf({ url: 'http://prom', config: '{', lokiUrl: 'ftp://x', lokiQuery: '' })), ['url', 'config', 'lokiUrl']);
  assert.deepEqual(problemsOf({ url: DEMO_URL, lokiUrl: 'ftp://x' }), {});
});

test("the default LogQL's line filter lets through every line the level rule could keep", () => {
  const filter = new RegExp(LOG_TEMPLATE.match(/\|~ "\(\?i\)(.*)"$/)[1], 'i');
  // one line for each way a line is kept: a stated level, then each error word and each warning word
  const kept = ['ERROR db down', 'level=warning msg=x', 'severity: crit', 'level=SEVERE', 'level=err', '2024-01-18 22:16:00 WARN x',
    '[FATAL] x', 'Exception in thread main', 'an error', 'fatal: x', 'panic: oops', 'call failed', 'Failure', 'fail', 'timeout after 2s',
    'timed out', 'connection refused', 'service unavailable', 'retrying in 5s'];
  assert.deepEqual(kept.filter((line) => levelOf(line) === 'INFO'), []);
  assert.deepEqual(kept.filter((line) => !filter.test(line)), []);
});
