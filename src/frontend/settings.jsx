import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button, Inline, Label, SectionMessage, Spinner, Stack, Text, TextArea, Textfield, Toggle,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { DEMO_URL, TEMPLATE } from '../settings.js';

const PRETTY = (config) => JSON.stringify(config, null, 2);

function App() {
  const [loaded, setLoaded] = useState(null);
  const [url, setUrl] = useState('');
  const [config, setConfig] = useState(PRETTY(TEMPLATE));
  const [token, setToken] = useState('');
  const [auto, setAuto] = useState(true);
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(false);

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
  const test = async () => {
    setBusy(true);
    const r = await invoke('settings:test', payload());
    setBusy(false);
    if (r?.error || !r?.services) {
      setNote({ appearance: 'error', title: 'The store could not be read', text: r?.error || 'No answer from Sherlog.' });
      return;
    }
    setNote({
      appearance: 'success',
      title: `Connected: ${r.services.length} services`,
      text: r.alarm ? `An alarm is firing now. Most abnormal: ${r.abnormal.join(', ')}.` : 'No alarm in the last 10 minutes: all quiet.',
    });
  };
  const save = async () => {
    setBusy(true);
    const r = await invoke('settings:save', payload());
    setBusy(false);
    setToken('');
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
      </Text>
      <SectionMessage appearance="information" title="No Prometheus to hand?">
        <Stack space="space.100">
          <Text>Try Sherlog's demo store: a simulated online shop with a different outage every hour, live now.</Text>
          <Button onClick={() => setUrl(DEMO_URL)}>Use the demo store</Button>
        </Stack>
      </SectionMessage>
      <Stack space="space.050">
        <Label labelFor="sherlog-url">Store URL</Label>
        <Textfield id="sherlog-url" value={url} placeholder="https://prometheus.example.com" onChange={(e) => setUrl(e.target.value)} />
      </Stack>
      {!demo && (
        <>
          <Stack space="space.050">
            <Label labelFor="sherlog-token">Bearer token (optional)</Label>
            <Textfield id="sherlog-token" type="password" value={token} onChange={(e) => setToken(e.target.value)}
              placeholder={loaded.hasToken ? 'A token is saved; type a new one to replace it' : 'Leave empty if the store needs none'} />
          </Stack>
          <Stack space="space.050">
            <Label labelFor="sherlog-queries">Queries</Label>
            <TextArea id="sherlog-queries" value={config} onChange={(e) => setConfig(e.target.value)} />
            <Text size="small">
              PromQL for latency_ms, error_rate, cpu_pct and memory_mb, each returning one series per service labelled
              by service_label. "calls" is optional: without it Sherlog still finds the service that went wrong, but
              cannot tell a cause from a service it slowed down. Add it (each service and the services it calls) for that.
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
        The URL and queries are kept in this site's app storage, the token as a secret; Sherlog receives them only
        when it reads the store, and keeps neither. Sherlog queries only public https addresses and never follows a
        redirect.
      </Text>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
