import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button, Inline, Label, SectionMessage, Spinner, Stack, Text, TextArea, Textfield, Toggle,
} from '@forge/react';
import { invoke, permissions } from '@forge/bridge';
import { DEMO_URL, TEMPLATE } from '../settings.js';

const PRETTY = (config) => JSON.stringify(config, null, 2);
const EGRESS_KEY = 'monitoring-store';

/** Let Sherlog's backend reach the store: Atlassian asks the admin in its own dialog, once per store. */
async function allowStore(url) {
  const origin = new URL(url.trim()).origin;
  const kept = await permissions.egress.get({ keys: [EGRESS_KEY] }).catch(() => null);
  if (kept?.results?.some((r) => r.configured?.some((c) => c.domain === origin))) return;
  await permissions.egress.set({ egresses: [{
    key: EGRESS_KEY,
    description: 'Your monitoring store: Sherlog reads 10 minutes of metrics from it when it investigates an incident.',
    configured: [{ domain: origin, type: ['FETCH_BACKEND_SIDE'] }],
  }] });
}

function App() {
  const [loaded, setLoaded] = useState(null);
  const [url, setUrl] = useState('');
  const [config, setConfig] = useState(PRETTY(TEMPLATE));
  const [token, setToken] = useState('');
  const [auto, setAuto] = useState(true);
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(false);
  // the fields are uncontrolled (typing stays in the browser, however fast); a new key shows a value set by code
  const [formKey, setFormKey] = useState(0);

  useEffect(() => {
    invoke('settings:get').then((r) => {
      if (r?.error) setNote({ appearance: 'error', title: 'Not allowed', text: r.error });
      else {
        setUrl(r.url || '');
        if (r.config) setConfig(PRETTY(r.config));
        setAuto(r.auto !== false);
      }
      setLoaded(r || {});
    }).catch(() => setLoaded({}));
  }, []);

  const demo = url.trim().replace(/\/+$/, '') === DEMO_URL;
  const payload = () => ({ url, config: demo ? null : config, token: token || undefined, auto });
  /** For the team's own store, Atlassian's approval first; false (with a note) when it is not given. */
  const allowed = async () => {
    if (demo) return true;
    try {
      await allowStore(url);
      return true;
    } catch (err) {
      setNote({ appearance: 'error', title: 'Sherlog may not reach this store', text: `Atlassian did not allow the connection${err?.message ? ` (${err.message})` : ''}. Only a Jira admin can approve it.` });
      return false;
    }
  };
  const test = async () => {
    setBusy(true);
    if (!(await allowed())) return setBusy(false);
    const r = await invoke('settings:test', payload());
    setBusy(false);
    if (r?.error || !r?.services) {
      setNote({ appearance: 'error', title: 'The store could not be read', text: r?.error || 'No answer from the store.' });
      return;
    }
    setNote({
      appearance: 'success',
      title: `Connected: ${r.services.length} services`,
      text: r.alarm ? `An alarm is firing now. Most abnormal: ${r.abnormal.join(', ')}.` : 'No alarm in the last 10 minutes: all quiet.',
    });
  };
  /** Fill "calls" from the store's own service-graph metrics, for the admin to read before saving. */
  const findCalls = async () => {
    setBusy(true);
    if (!(await allowed())) return setBusy(false);
    const r = await invoke('settings:graph', payload());
    setBusy(false);
    if (!r?.config) {
      setNote({ appearance: r?.why ? 'warning' : 'error', title: 'No call graph found', text: r?.why || r?.error || 'No answer from the store.' });
      return;
    }
    setConfig(PRETTY(r.config));
    setFormKey((k) => k + 1);
    setNote({
      appearance: 'success',
      title: `Found ${r.edges} ${r.edges === 1 ? 'call' : 'calls'} between ${r.services} services`,
      text: `From ${r.metric} in your store, over the last hour. They are in the Queries field now, under "calls": read them, then Save.`,
    });
  };
  const save = async () => {
    setBusy(true);
    if (!(await allowed())) return setBusy(false);
    const r = await invoke('settings:save', payload());
    setBusy(false);
    setToken('');
    setFormKey((k) => k + 1);
    setNote(r?.saved
      ? { appearance: 'success', title: 'Saved', text: auto ? 'New incidents will be investigated from this store as they are created.' : 'Saved. Investigations start from the Sherlog panel.' }
      : { appearance: 'error', title: 'Not saved', text: r?.error || 'Try again.' });
  };

  if (!loaded) return <Spinner label="Loading Sherlog settings" />;
  return (
    <Stack space="space.300">
      <Text>
        Connect your monitoring and every new incident is investigated before anyone opens it: Sherlog reads the 10
        minutes before the incident from your Prometheus-compatible store (Prometheus, Grafana Mimir, Thanos,
        VictoriaMetrics, Grafana Cloud), finds the service that broke, and posts the verdict as an internal comment.
        It all happens inside Atlassian, on Atlassian-hosted Claude: your metrics go to no one else.
      </Text>
      <SectionMessage appearance="information" title="No Prometheus to hand?">
        <Stack space="space.100">
          <Text>Try Sherlog's demo store: a simulated online shop with a different outage every hour, live now.</Text>
          <Button onClick={() => { setUrl(DEMO_URL); setFormKey((k) => k + 1); }}>Use the demo store</Button>
        </Stack>
      </SectionMessage>
      <Stack space="space.050">
        <Label labelFor="sherlog-url">Store URL</Label>
        <Textfield key={`url-${formKey}`} id="sherlog-url" defaultValue={url} placeholder="https://prometheus.example.com" onChange={(e) => setUrl(e.target.value)} />
      </Stack>
      {!demo && (
        <>
          <Stack space="space.050">
            <Label labelFor="sherlog-token">Token (optional)</Label>
            <Textfield key={`token-${formKey}`} id="sherlog-token" type="password" defaultValue="" onChange={(e) => setToken(e.target.value)}
              placeholder={loaded.hasToken ? 'A token is saved; type a new one to replace it' : 'Leave empty if the store needs none'} />
            <Text>A bearer token, or user:password for Basic auth. Grafana Cloud: your instance ID, a colon, then an access
              policy token with metrics:read.</Text>
          </Stack>
          <Stack space="space.050">
            <Label labelFor="sherlog-queries">Queries</Label>
            <TextArea key={`queries-${formKey}`} id="sherlog-queries" defaultValue={config} onChange={(e) => setConfig(e.target.value)} />
            <Text size="small">
              PromQL for latency_ms, error_rate, cpu_pct and memory_mb, each returning one series per service labelled
              by service_label. "calls" is optional: without it Sherlog still finds the service that went wrong, but
              cannot tell a cause from a service it slowed down. Add it (each service and the services it calls) for that.
            </Text>
            <Inline>
              <Button isDisabled={busy} onClick={findCalls}>Find who calls whom</Button>
            </Inline>
            <Text size="small">
              Fills "calls" from your store's own service-graph metrics (an OpenTelemetry or Tempo service graph, or
              Istio), for you to read before saving. With no "calls" saved, Sherlog looks for them at every run.
              After a verdict it also asks your store whether that service was deployed just before the outage
              (kube-state-metrics, a Deployment of the same name). If yours are named otherwise, set "deploy_label"
              to the kube_replicaset_labels label that holds the service name.
            </Text>
          </Stack>
        </>
      )}
      <Inline space="space.100" alignBlock="center">
        <Toggle id="sherlog-auto" isChecked={auto} onChange={() => setAuto(!auto)} />
        <Label labelFor="sherlog-auto">Investigate new incidents automatically</Label>
      </Inline>
      <Inline space="space.100">
        <Button isDisabled={busy} onClick={test}>Test connection</Button>
        <Button appearance="primary" isDisabled={busy} onClick={save}>Save</Button>
      </Inline>
      {note && <SectionMessage appearance={note.appearance} title={note.title}><Text>{note.text}</Text></SectionMessage>}
      <Text size="small">
        The URL and queries are kept in this site's app storage, the token as a secret. Sherlog reads your store from
        Atlassian's own servers, only after you approve it in Atlassian's dialog (you can remove it any time in
        Atlassian Administration, Connected apps, Sherlog, Data management), and keeps only a summary of each verdict.
      </Text>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
