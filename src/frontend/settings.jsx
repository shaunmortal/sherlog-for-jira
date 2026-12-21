import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button, ErrorMessage, Inline, Label, SectionMessage, Select, Spinner, Stack, Text, TextArea, Textfield, Toggle,
} from '@forge/react';
import { invoke, permissions } from '@forge/bridge';
import { DATADOG_KEY_WORDS, DEMO_URL, LOG_TEMPLATE, METRICS, TEMPLATE, datadogApi, problemsOf } from '../settings.js';
import { NO_STORE } from '../edition.js';
import { CUSTOM, PRESETS, presetOf, withPreset } from '../presets.js';
import { MAX_LINES, PER_SERVICE_LINES } from '../loki.js';
import { sourcesLine } from '../deploys.js';
import { MAX_LOG_CHARS } from '../engine/incident.js';
import { LATE_RECORD, QUIET_RECORD } from './verdict-words.js';
import { GateSetup } from './gate-setup.jsx';
import { AlertIntake } from './intake.jsx';
import { DeployGuard } from './deploy-guard.jsx';
import { DatadogFields, NEW_DATADOG, draftOf } from './datadog.jsx';
import { RecordKey } from './record.jsx';

/** What the settings resolvers in src/settings-page.js answer: settings:get and settings:save, then settings:test (the store's
    services now) and settings:graph (how many services its call graph joins).
    @typedef {{ issueKey?: string, at: number, result: boolean }} GateSeen
    @typedef {{ error?: string, url?: string, config?: Record<string, any>, auto?: boolean, nothingStandsOut?: boolean, saved?: boolean,
      lokiUrl?: string, lokiQuery?: string, hasLokiToken?: boolean, source?: 'datadog', datadog?: Record<string, any>,
      hasDatadogApiKey?: boolean, hasDatadogAppKey?: boolean,
      gateFailsClosed?: boolean, gateSeparateDuties?: boolean, gateSeen?: GateSeen | null, noEgress?: boolean,
      gate?: import('./gate-setup.jsx').Gate | null }} SettingsAnswer
    @typedef {{ error?: string, lines?: number, services?: string[] }} LogsAnswer
    @typedef {{ kind: string, words: string, found: boolean | null }} ChangeSource
    @typedef {{ error?: string, labels?: string[], services?: string[], alarm?: boolean, abnormal?: string[], logs?: LogsAnswer,
      changes?: ChangeSource[], found?: Record<string, string[]> }} TestAnswer
    @typedef {{ error?: string, why?: string, config?: Record<string, any>, edges?: number, services?: number, metric?: string }} GraphAnswer */

const PRETTY = (config) => JSON.stringify(config, null, 2);
// each address Sherlog's backend may reach, approved by the admin in Atlassian's own dialog, under a key of its own
const STORE_EGRESS = { key: 'monitoring-store', what: 'this store',
  description: 'Your monitoring store: Sherlog reads 10 minutes of metrics from it when it investigates an incident.' };
const LOKI_EGRESS = { key: 'logs-store', what: 'Loki',
  description: 'Your Loki: Sherlog reads the warning and error lines of 10 minutes of logs from it when it investigates an incident.' };
const DATADOG_EGRESS = { key: 'datadog', what: 'Datadog',
  description: "Datadog's API: Sherlog reads 10 minutes of your metrics from it when it investigates an incident." };
const SOURCE_OPTIONS = [{ label: 'A Prometheus-compatible store', value: 'store' }, { label: 'Datadog', value: 'datadog' }];
const METRIC_WORDS = { latency_ms: 'latency', error_rate: 'error rate', cpu_pct: 'CPU', memory_mb: 'memory' };
const MAX_NAMED = 10; // services named by Test connection
const PRESET_OPTIONS = [...PRESETS.map((p) => ({ label: p.name, value: p.id })),
  { label: 'Custom: write the queries yourself, as JSON', value: CUSTOM }];
const CUSTOM_ABOUT = 'Write the four queries yourself in the JSON below. Settings saved before presets existed are here.';
const option = (name) => ({ label: name, value: name });
/** @type {[Intl.RelativeTimeFormatUnit, number][]} */
const SPANS = [['day', 86_400_000], ['hour', 3_600_000], ['minute', 60_000]];

/** "2 hours ago", or "just now" under a minute. */
function ago(at) {
  const gap = Date.now() - at;
  const [unit, size] = SPANS.find(([, ms]) => gap >= ms) ?? [];
  return unit ? new Intl.RelativeTimeFormat('en').format(-Math.floor(gap / size), unit) : 'just now';
}

/** When the resolve gate last ran (src/resolve-gate.js fixGate notes it). @param {GateSeen} seen */
function gateSeenWords(seen) {
  const on = seen.issueKey ? ` on ${seen.issueKey}` : '';
  return `Resolve gate: seen working${on}, ${ago(seen.at)}. It ${seen.result ? 'let the transition through' : 'kept the work item open'}.`;
}

/** The JSON as an object, or null when it does not parse to one. */
function objectOf(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** Let Sherlog's backend reach `url`'s origin: Atlassian asks the admin in its own dialog, once per address. */
async function allow(url, { key, description }) {
  const origin = new URL(url.trim()).origin;
  const kept = await permissions.egress.get({ keys: [key] }).catch(() => null);
  if (kept?.results?.some((r) => r.configured?.some((c) => c.domain === origin))) return;
  await permissions.egress.set({ egresses: [{
    key,
    description,
    configured: [{ domain: origin, type: [/** @type {import('@forge/egress').EgressType} */ ('FETCH_BACKEND_SIDE')] }],
  }] });
}

/** What Test connection found in Datadog: the services by their tag, and how many each query found; '' for a store.
    @param {Record<string, string[]>} [found] */
function foundWords(found) {
  if (!found) return '';
  const services = [...new Set(METRICS.flatMap((m) => found[m]))].sort();
  const named = services.length ? `${services.slice(0, MAX_NAMED).join(', ')}${services.length > MAX_NAMED ? ` and ${services.length - MAX_NAMED} more` : ''}` : 'none';
  const none = METRICS.filter((m) => !found[m].length).map((m) => METRIC_WORDS[m]);
  return ` Services by their tag: ${named}. Services each query found: ${METRICS.map((m) => `${METRIC_WORDS[m]} ${found[m].length}`).join(', ')}.`
    + (none.length ? ` Check the ${[none.slice(0, -1).join(', '), none.at(-1)].filter(Boolean).join(' and ')} `
      + `${none.length === 1 ? 'query: it found' : 'queries: they found'} no service.` : '');
}

/** What Test connection found of the logs, in a sentence; '' without a Loki. @param {LogsAnswer} [logs] */
function logsWords(logs) {
  if (!logs) return '';
  if (logs.error) return ` Loki could not be read: ${logs.error} Until it can, runs read the metrics alone.`;
  return ` Loki: ${logs.lines} warning and error ${logs.lines === 1 ? 'line' : 'lines'} in the last 10 minutes from `
    + `${logs.services.join(', ')}. A run reads every service's.`;
}

function App() {
  const [loaded, setLoaded] = useState(null);
  const [url, setUrl] = useState('');
  const [config, setConfig] = useState(PRETTY(TEMPLATE));
  const [preset, setPreset] = useState(presetOf(TEMPLATE).id);
  const [token, setToken] = useState('');
  const [lokiUrl, setLokiUrl] = useState(''); // optional: logs beside the metrics
  const [lokiQuery, setLokiQuery] = useState(LOG_TEMPLATE);
  const [lokiToken, setLokiToken] = useState('');
  const [source, setSource] = useState('store'); // or 'datadog'
  const [datadog, setDatadog] = useState(NEW_DATADOG);
  const [datadogKeys, setDatadogKeys] = useState({ datadogApiKey: '', datadogAppKey: '' }); // as typed, never as kept
  const [auto, setAuto] = useState(true);
  const [quiet, setQuiet] = useState(false); // "nothing stands out": off unless turned on
  const [failsClosed, setFailsClosed] = useState(false); // the resolve gate's stricter mode: off unless turned on
  const [separate, setSeparate] = useState(false);
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(false); // problems are shown beside their fields after the first Test or Save
  const [labels, setLabels] = useState([]); // found on the store's series by Test connection
  const [typed, setTyped] = useState('');
  const [labelProblem, setLabelProblem] = useState(null);
  const [advanced, setAdvanced] = useState(false);
  // the fields are uncontrolled (typing stays in the browser, however fast); a new key shows a value set by code
  const [formKey, setFormKey] = useState(0);
  const [jsonKey, setJsonKey] = useState(0);
  const [labelKey, setLabelKey] = useState(0);

  useEffect(() => {
    invoke('settings:get').then((/** @type {SettingsAnswer} */ r) => {
      if (r?.error) setNote({ appearance: 'error', title: 'Not allowed', text: r.error });
      else {
        if (r.datadog) {
          setSource('datadog');
          setDatadog(draftOf(r.datadog));
        } else setUrl(r.url || '');
        if (r.config) {
          setConfig(PRETTY(r.config));
          setPreset(presetOf(r.config).id);
        }
        setAuto(r.auto !== false);
        setLokiUrl(r.lokiUrl || '');
        setLokiQuery(r.lokiQuery || LOG_TEMPLATE);
        setQuiet(r.nothingStandsOut === true);
        setFailsClosed(r.gateFailsClosed === true);
        setSeparate(r.gateSeparateDuties === true);
      }
      setLoaded(r || {});
    }).catch(() => setLoaded({ unread: true })); // never a form of defaults to save over what is kept
  }, []);

  const noEgress = !!loaded?.noEgress; // the Forge-only edition: no store but the demo store, as the server refuses
  const fromDatadog = source === 'datadog' && !noEgress;
  const demo = !fromDatadog && url.trim().replace(/\/+$/, '') === DEMO_URL;
  const parsed = objectOf(config);
  const chosen = PRESETS.find((p) => p.id === preset);
  /** A Datadog key neither typed nor kept, by field, as the server refuses it. */
  const keyProblems = () => Object.fromEntries(Object.entries(DATADOG_KEY_WORDS)
    .filter(([field]) => !datadogKeys[field] && !loaded?.[field.replace('datadog', 'hasDatadog')]));
  const problems = noEgress && !demo ? { url: NO_STORE }
    : fromDatadog ? { ...problemsOf({ source: 'datadog', datadog }), ...keyProblems() }
      : problemsOf({ url, config, lokiUrl, lokiQuery });
  const urlProblem = checked ? problems.url : null;
  const lokiUrlProblem = checked ? problems.lokiUrl : null;
  const lokiQueryProblem = checked ? problems.lokiQuery : null;
  const jsonProblem = checked || !parsed ? problems.config ?? problems.queries ?? problems.deploy_label ?? problems.app_names : null;
  const showJson = advanced || !chosen || !!jsonProblem;
  const label = parsed?.service_label ?? '';

  const setJson = (next) => {
    setConfig(PRETTY(next));
    setJsonKey((k) => k + 1);
  };
  const choosePreset = (id) => {
    setPreset(id);
    setLabelProblem(null);
    setLabelKey((k) => k + 1);
    if (id !== CUSTOM) setJson(withPreset(parsed, id));
  };
  const chooseLabel = (name) => {
    try {
      setJson(withPreset(parsed, preset, name.trim()));
      setLabelProblem(null);
    } catch (err) {
      setLabelProblem(err.message);
    }
  };
  const editJson = (text) => {
    setConfig(text);
    setLabelKey((k) => k + 1);
    const next = objectOf(text);
    if (next) setPreset(presetOf(next).id);
  };

  const opted = { auto, nothingStandsOut: quiet, gateFailsClosed: failsClosed, gateSeparateDuties: separate };
  const payload = () => (fromDatadog
    ? { source: 'datadog', datadog, datadogApiKey: datadogKeys.datadogApiKey || undefined, datadogAppKey: datadogKeys.datadogAppKey || undefined, ...opted }
    : { url, config: demo ? null : config, token: token || undefined, lokiUrl, lokiQuery, lokiToken: lokiToken || undefined, ...opted });
  /** The same checks as the server's, shown beside each field; false when one fails. */
  const valid = () => {
    setChecked(true);
    return !Object.keys(problems).length && (demo || fromDatadog || !labelProblem);
  };
  /** For the team's own store, and its Loki if given, Atlassian's approval first; false (with a note) when it is not
      given. */
  const allowed = async () => {
    if (demo) return true;
    const egresses = fromDatadog ? [{ ...DATADOG_EGRESS, url: datadogApi(datadog.site) }]
      : [{ ...STORE_EGRESS, url }, ...(lokiUrl.trim() ? [{ ...LOKI_EGRESS, url: lokiUrl }] : [])];
    for (const egress of egresses) {
      try {
        await allow(egress.url, egress);
      } catch (err) {
        setNote({ appearance: 'error', title: `Sherlog may not reach ${egress.what}`, text: `Atlassian did not allow the connection${err?.message ? ` (${err.message})` : ''}. Only a Jira admin can approve it.` });
        return false;
      }
    }
    return true;
  };
  const test = async () => {
    if (!valid()) return;
    setBusy(true);
    if (!(await allowed())) return setBusy(false);
    const r = /** @type {TestAnswer} */ (await invoke('settings:test', payload()).catch(() => null));
    setBusy(false);
    if (r?.labels?.length) setLabels(r.labels);
    if (r?.error || !r?.services) {
      const what = fromDatadog ? 'Datadog' : 'The store';
      setNote({ appearance: 'error', title: `${what} could not be read`, text: (r?.error || `No answer from ${fromDatadog ? 'Datadog' : 'the store'}.`)
        + foundWords(r?.found) });
      return;
    }
    setNote({
      appearance: r.logs?.error || (r.found && METRICS.some((m) => !r.found[m].length)) ? 'warning' : 'success',
      title: `Connected: ${r.services.length} services`,
      text: (r.alarm ? `An alarm is firing now. Most abnormal: ${r.abnormal.join(', ')}.` : 'No alarm in the last 10 minutes: all quiet.')
        + foundWords(r.found) + logsWords(r.logs)
        + (r.changes ? ` To name the deploy to roll back, Sherlog looks for each of these. ${sourcesLine(r.changes)}` : ''),
    });
  };
  /** Fill "calls" from the store's own service-graph metrics, for the admin to read before saving. */
  const findCalls = async () => {
    if (!valid()) return;
    setBusy(true);
    if (!(await allowed())) return setBusy(false);
    const r = /** @type {GraphAnswer} */ (await invoke('settings:graph', payload()).catch(() => null));
    setBusy(false);
    if (!r?.config) {
      setNote({ appearance: r?.why ? 'warning' : 'error', title: 'No call graph found', text: r?.why || r?.error || 'No answer from the store.' });
      return;
    }
    setJson(r.config);
    setAdvanced(true);
    setNote({
      appearance: 'success',
      title: `Found ${r.edges} ${r.edges === 1 ? 'call' : 'calls'} between ${r.services} services`,
      text: `From ${r.metric} in your store, over the last hour. They are in the Queries field now, under "calls": read them, then Save.`,
    });
  };
  const save = async () => {
    if (!valid()) return;
    setBusy(true);
    if (!(await allowed())) return setBusy(false);
    const r = /** @type {SettingsAnswer} */ (await invoke('settings:save', payload()).catch(() => null));
    setBusy(false);
    setToken('');
    setLokiToken('');
    setDatadogKeys({ datadogApiKey: '', datadogAppKey: '' });
    setFormKey((k) => k + 1);
    // the gate's state line says what is saved, and a Datadog key saved is said to be
    if (r?.saved) {
      setLoaded({ ...loaded, gateFailsClosed: failsClosed, hasDatadogApiKey: fromDatadog && (loaded.hasDatadogApiKey || !!datadogKeys.datadogApiKey),
        hasDatadogAppKey: fromDatadog && (loaded.hasDatadogAppKey || !!datadogKeys.datadogAppKey) });
    }
    setNote(r?.saved
      ? { appearance: 'success', title: 'Saved', text: auto ? 'New incidents will be investigated from this store as they are created.' : 'Saved. Investigations start from the Sherlog panel.' }
      : { appearance: 'error', title: 'Not saved', text: r?.error || 'Try again.' });
  };

  const labelOptions = [...labels, ...(typed && !labels.includes(typed.trim()) ? [typed.trim()] : [])].map(option);
  if (!loaded) return <Spinner label="Loading Sherlog settings" />;
  if (loaded.unread) return <SectionMessage appearance="error" title="Sherlog's settings could not be read"><Text>Open this page again in a minute. Nothing was changed.</Text></SectionMessage>;
  return (
    <Stack space="space.300">
      {noEgress ? (
        <>
          <Text>
            {NO_STORE} Each sherlog-incident/1 file it is sent, or that is attached, is investigated by itself, inside
            Atlassian, on Atlassian-hosted Claude, and its fix is checked from the file of the 10 minutes after the rollback.
          </Text>
          <AlertIntake first />
        </>
      ) : (
        <Text>
          Connect your monitoring and every new incident is investigated before anyone opens it: Sherlog reads the 10
          minutes before the incident from your Prometheus-compatible store (Prometheus, Grafana Mimir, Thanos,
          VictoriaMetrics, Grafana Cloud) or from Datadog, finds the service that broke, and posts the verdict as an internal comment.
          It all happens inside Atlassian, on Atlassian-hosted Claude: your metrics go to no one else.
        </Text>
      )}
      <SectionMessage appearance="information" title={noEgress ? 'Try it without a file' : 'No Prometheus to hand?'}>
        <Stack space="space.100">
          <Text>Try Sherlog's demo store: a simulated online shop, built into the app, with a different outage each hour.</Text>
          <Button onClick={() => { setSource('store'); setUrl(DEMO_URL); setFormKey((k) => k + 1); }}>Use the demo store</Button>
        </Stack>
      </SectionMessage>
      {!noEgress && (
        <Stack space="space.050">
          <Label labelFor="sherlog-source">Where your metrics are</Label>
          <Select inputId="sherlog-source" options={SOURCE_OPTIONS} value={SOURCE_OPTIONS.find((o) => o.value === source)}
            onChange={(o) => o && setSource(o.value)} />
        </Stack>
      )}
      {fromDatadog && (
        <DatadogFields draft={datadog} onChange={setDatadog} problems={checked ? problems : {}} formKey={formKey}
          saved={{ api: !!loaded.hasDatadogApiKey, app: !!loaded.hasDatadogAppKey }}
          onKey={(field, value) => setDatadogKeys((keys) => ({ ...keys, [field]: value }))} />
      )}
      {!fromDatadog && <Stack space="space.050">
        <Label labelFor="sherlog-url">Store URL</Label>
        <Textfield key={`url-${formKey}`} id="sherlog-url" defaultValue={url} placeholder="https://prometheus.example.com"
          isInvalid={!!urlProblem} onChange={(e) => setUrl(e.target.value)} />
        {urlProblem && <ErrorMessage>{urlProblem}</ErrorMessage>}
        {demo && <Text>This address only names Sherlog's demo store. The store is built into the app: nothing is fetched from it.</Text>}
      </Stack>}
      {!demo && !noEgress && !fromDatadog && (
        <>
          <Stack space="space.050">
            <Label labelFor="sherlog-token">Token (optional)</Label>
            <Textfield key={`token-${formKey}`} id="sherlog-token" type="password" defaultValue="" onChange={(e) => setToken(e.target.value)}
              placeholder={loaded.hasToken ? 'A token is saved; type a new one to replace it' : 'Leave empty if the store needs none'} />
            <Text>A bearer token, or user:password for Basic auth. Grafana Cloud: your instance ID, a colon, then an access
              policy token with metrics:read.</Text>
          </Stack>
          <Stack space="space.050">
            <Label labelFor="sherlog-preset">What sends metrics to your store</Label>
            <Select inputId="sherlog-preset" options={PRESET_OPTIONS} value={PRESET_OPTIONS.find((o) => o.value === preset)}
              isDisabled={!parsed} onChange={(o) => o && choosePreset(o.value)} />
            <Text size="small">{chosen ? chosen.about : CUSTOM_ABOUT}</Text>
          </Stack>
          {(!chosen || chosen.choose) && (
            <Stack space="space.050">
              <Label labelFor="sherlog-label">Service label</Label>
              {labels.length ? (
                <Select inputId="sherlog-label" options={labelOptions} value={label ? option(label) : null} isSearchable
                  isDisabled={!parsed} isInvalid={!!labelProblem} onInputChange={(text) => setTyped(text || '')}
                  onChange={(o) => o && chooseLabel(o.value)} />
              ) : (
                <Textfield key={`label-${preset}-${labelKey}`} id="sherlog-label" defaultValue={label} isDisabled={!parsed}
                  isInvalid={!!labelProblem} onChange={(e) => chooseLabel(e.target.value)} />
              )}
              {labelProblem ? <ErrorMessage>{labelProblem}</ErrorMessage> : (
                <Text size="small">
                  {labels.length ? `The ${labels.length} labels on the series your queries read; type to use another.`
                    : "The label that holds each service's name. Test connection lists the labels on the series your queries read."}
                </Text>
              )}
            </Stack>
          )}
          {chosen && (
            <Inline space="space.100" alignBlock="center">
              <Toggle id="sherlog-advanced" isChecked={showJson} isDisabled={!!jsonProblem} onChange={() => setAdvanced(!advanced)} />
              <Label labelFor="sherlog-advanced">Show the queries as JSON (advanced)</Label>
            </Inline>
          )}
          {showJson && (
            <Stack space="space.050">
              <Label labelFor="sherlog-queries">Queries</Label>
              <TextArea key={`queries-${jsonKey}`} id="sherlog-queries" defaultValue={config} isMonospaced isInvalid={!!jsonProblem}
                onChange={(e) => editJson(e.target.value)} />
              {jsonProblem && <ErrorMessage>{jsonProblem}</ErrorMessage>}
              <Text size="small">
                PromQL for latency_ms, error_rate, cpu_pct and memory_mb, each returning one series per service labelled
                by service_label. "calls" is optional: without it Sherlog still finds the service that went wrong, but
                cannot tell a cause from a service it slowed down. Add it (each service and the services it calls) for that.
              </Text>
            </Stack>
          )}
          <Stack space="space.050">
            <Inline>
              <Button isDisabled={busy} onClick={findCalls}>Find who calls whom</Button>
            </Inline>
            <Text size="small">
              Fills "calls" from your store's own service-graph metrics (an OpenTelemetry or Tempo service graph, or
              Istio), for you to read before saving. With no "calls" saved, Sherlog looks for them at every run.
              After a verdict it also asks your store what changed that service just before the outage: a new
              ReplicaSet (kube-state-metrics, a Deployment of the same name), an Argo CD sync, a Flux revision or a
              Helm release revision, each only if your store has its metrics. If your Deployments are named otherwise,
              set "deploy_label" to the kube_replicaset_labels label that holds the service name; if an Application,
              Flux object or release is, map each service to it in "app_names", such as{' '}
              {'"app_names": {"checkout": "shop-checkout"}'}.
            </Text>
          </Stack>
          <Stack space="space.050">
            <Label labelFor="sherlog-loki-url">Loki URL (optional)</Label>
            <Textfield key={`loki-url-${formKey}`} id="sherlog-loki-url" defaultValue={lokiUrl} placeholder="https://logs-prod-012.grafana.net"
              isInvalid={!!lokiUrlProblem} onChange={(e) => setLokiUrl(e.target.value)} />
            {lokiUrlProblem ? <ErrorMessage>{lokiUrlProblem}</ErrorMessage> : (
              <Text size="small">
                With Grafana Loki, Sherlog also reads the warning and error lines each service logged in those 10 minutes,
                up to just after the alarm, for Claude beside the metrics. If Loki cannot be read, the run goes on with the
                metrics and says so. Leave it empty to read metrics only.
              </Text>
            )}
          </Stack>
          {lokiUrl.trim() && (
            <>
              <Stack space="space.050">
                <Label labelFor="sherlog-loki-token">Loki token (optional)</Label>
                <Textfield key={`loki-token-${formKey}`} id="sherlog-loki-token" type="password" defaultValue="" onChange={(e) => setLokiToken(e.target.value)}
                  placeholder={loaded.hasLokiToken ? 'A token is saved; type a new one to replace it' : 'Leave empty if Loki needs none'} />
                <Text size="small">A bearer token, or user:password for Basic auth. Grafana Cloud: your Loki user ID, a colon,
                  then an access policy token with logs:read.</Text>
              </Stack>
              <Stack space="space.050">
                <Label labelFor="sherlog-loki-query">LogQL for each service</Label>
                <TextArea key={`loki-query-${formKey}`} id="sherlog-loki-query" defaultValue={lokiQuery} isMonospaced
                  isInvalid={!!lokiQueryProblem} onChange={(e) => setLokiQuery(e.target.value)} />
                {lokiQueryProblem ? <ErrorMessage>{lokiQueryProblem}</ErrorMessage> : (
                  <Text size="small">
                    {"$service is replaced by each service's name, as your queries' service label holds it. The filter "
                      + 'lets through any line that may be a warning or an error; Sherlog keeps those whose level, stated or '
                      + `read from their words, is WARN or ERROR: at most ${PER_SERVICE_LINES} a service and `
                      + `${MAX_LINES.toLocaleString('en')} in all, each cut to ${MAX_LOG_CHARS} characters.`}
                  </Text>
                )}
              </Stack>
            </>
          )}
        </>
      )}
      <Inline space="space.100" alignBlock="center">
        <Toggle id="sherlog-auto" isChecked={auto} onChange={() => setAuto(!auto)} />
        <Label labelFor="sherlog-auto">Investigate new incidents automatically</Label>
      </Inline>
      <Stack space="space.050">
        <Inline space="space.100" alignBlock="center">
          <Toggle id="sherlog-quiet" isChecked={quiet} onChange={() => setQuiet(!quiet)} />
          <Label labelFor="sherlog-quiet">Say when nothing stands out, without asking Claude</Label>
        </Inline>
        <Text size="small">{`Off unless you turn it on. ${QUIET_RECORD} ${LATE_RECORD} Turn it on only where your incidents' start times are exact. On any run it stops, a person can still have Claude investigate anyway.`}</Text>
      </Stack>
      <Stack space="space.050">
        <GateSetup saved={loaded.gate ?? null} failsClosed={loaded.gateFailsClosed === true} />
        {loaded.gateSeen && <Text>{gateSeenWords(loaded.gateSeen)}</Text>}
        <Inline space="space.100" alignBlock="center">
          <Toggle id="sherlog-gate-closed" isChecked={failsClosed} onChange={() => setFailsClosed(!failsClosed)} />
          <Label labelFor="sherlog-gate-closed">Resolve gate: fail closed</Label>
        </Inline>
        <Text size="small">
          Off unless you turn it on. When Sherlog cannot read its record of a work item, the gate keeps it open instead
          of letting it through. Sherlog must still read this setting: if it cannot, it lets the transition through.
        </Text>
        <Inline space="space.100" alignBlock="center">
          <Toggle id="sherlog-gate-separate" isChecked={separate} onChange={() => setSeparate(!separate)} />
          <Label labelFor="sherlog-gate-separate">Resolve gate: separation of duties</Label>
        </Inline>
        <Text size="small">
          Off unless you turn it on. A sign-off without the fix check then counts only when someone else resolves the
          incident. Jira's record of the sign-off's comment says who signed off; if Jira cannot be asked, fail closed
          decides.
        </Text>
      </Stack>
      <Inline space="space.100">
        <Button isDisabled={busy} onClick={test}>Test connection</Button>
        <Button appearance="primary" isDisabled={busy} onClick={save}>Save</Button>
      </Inline>
      {note && <SectionMessage appearance={note.appearance} title={note.title}><Text>{note.text}</Text></SectionMessage>}
      {!noEgress && (
        <Text size="small">
          The URLs and queries are kept in this site's app storage, the tokens and Datadog's keys as secrets. Sherlog reads
          your store, and Loki if you give it, or Datadog, from Atlassian's own servers, only after you approve each in Atlassian's dialog (you can
          remove them any time in Atlassian Administration, Connected apps, Sherlog, Data management), and keeps only a
          summary of each verdict, never a log line itself unless the verdict's own words quote one.
        </Text>
      )}
      {!noEgress && <AlertIntake first={false} />}
      <DeployGuard />
      <RecordKey />
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
