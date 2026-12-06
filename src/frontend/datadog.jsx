import React from 'react';
import { ErrorMessage, Label, Select, Stack, Text, TextArea, Textfield } from '@forge/react';
import { DATADOG_QUERIES, DATADOG_QUERY_FIELDS, DATADOG_SITES, DATADOG_TAG, DATADOG_VERSIONS } from '../settings.js';
import { LOOK_BACK_MINUTES } from '../deploys.js';

/** Datadog's settings as the page edits them: the call graph as the JSON text typed.
    @typedef {{ site: string, tag: string, queries: Record<string, string>, versions: string, calls: string }} DatadogDraft */

/** A fresh Datadog's settings: the defaults, on Datadog's first site. @type {DatadogDraft} */
export const NEW_DATADOG = { site: DATADOG_SITES[0], tag: DATADOG_TAG, queries: DATADOG_QUERIES, versions: DATADOG_VERSIONS, calls: '' };

/** Datadog's settings as kept, for the page to edit. */
export const draftOf = (kept) => ({ ...NEW_DATADOG, ...kept, versions: kept.versions ?? '',
  calls: kept.calls ? JSON.stringify(kept.calls, null, 2) : '' });

const SITE_OPTIONS = DATADOG_SITES.map((site) => ({ label: site, value: site }));

/** A field under its Label, with its problem beside it, else what it is for. The Label is written where the field is,
    with the field's id, as test/a11y.test.js reads them.
    @param {{ label: any, problem?: string, about?: string, children: any }} props */
function Field({ label, problem, about, children }) {
  return (
    <Stack space="space.050">
      {label}
      {children}
      {problem ? <ErrorMessage>{problem}</ErrorMessage> : about && <Text size="small">{about}</Text>}
    </Stack>
  );
}

const KEY_SAVED = 'A key is saved; type a new one to replace it';

/** Datadog's fields on the settings page: its site, its two keys (typed, never shown), the tag that names a service,
    the four queries, the versions query and the call graph. `problems` by field, as src/settings.js problemsOf gives
    them; `saved` says which keys are kept. Each key typed goes to `onKey(field, value)`. */
export function DatadogFields({ draft, onChange, problems, saved, formKey, onKey }) {
  const set = (part) => onChange({ ...draft, ...part });
  /** What each of the four query fields shows and does. */
  const query = (m) => ({ defaultValue: draft.queries[m], isMonospaced: true, isInvalid: !!problems[DATADOG_QUERY_FIELDS[m]],
    onChange: (e) => set({ queries: { ...draft.queries, [m]: e.target.value } }) });
  const queryField = (m, label, area) => <Field key={m} label={label} problem={problems[DATADOG_QUERY_FIELDS[m]]}>{area}</Field>;
  return (
    <>
      <Field label={<Label labelFor="sherlog-dd-site">Datadog site</Label>} problem={problems.datadogSite}
        about="The site in your Datadog address: app.datadoghq.com is datadoghq.com, app.datadoghq.eu is datadoghq.eu, us5.datadoghq.com is us5.datadoghq.com.">
        <Select inputId="sherlog-dd-site" options={SITE_OPTIONS} value={SITE_OPTIONS.find((o) => o.value === draft.site) ?? null}
          isInvalid={!!problems.datadogSite} onChange={(o) => o && set({ site: o.value })} />
      </Field>
      <Field label={<Label labelFor="sherlog-dd-api-key">Datadog API key</Label>} problem={problems.datadogApiKey}>
        <Textfield key={`api-key-${formKey}`} id="sherlog-dd-api-key" type="password" defaultValue="" isInvalid={!!problems.datadogApiKey}
          placeholder={saved.api ? KEY_SAVED : 'Organization Settings, API Keys'} onChange={(e) => onKey('datadogApiKey', e.target.value)} />
      </Field>
      <Field label={<Label labelFor="sherlog-dd-app-key">Datadog application key</Label>} problem={problems.datadogAppKey}>
        <Textfield key={`app-key-${formKey}`} id="sherlog-dd-app-key" type="password" defaultValue="" isInvalid={!!problems.datadogAppKey}
          placeholder={saved.app ? KEY_SAVED : 'Organization Settings, Application Keys'} onChange={(e) => onKey('datadogAppKey', e.target.value)} />
      </Field>
      <Text size="small">
        The application key needs only the timeseries_query scope. Both keys are kept as Forge secrets, sent only to
        Datadog, and never shown on this page again.
      </Text>
      <Field label={<Label labelFor="sherlog-dd-tag">Service tag</Label>} problem={problems.datadogTag}
        about="The tag that names each service: service, with Datadog's Unified Service Tagging.">
        <Textfield key={`tag-${formKey}`} id="sherlog-dd-tag" defaultValue={draft.tag} isInvalid={!!problems.datadogTag}
          onChange={(e) => set({ tag: e.target.value })} />
      </Field>
      {queryField('latency_ms', <Label labelFor="sherlog-dd-latency">Latency query (milliseconds)</Label>,
        <TextArea key={`latency-${formKey}`} id="sherlog-dd-latency" {...query('latency_ms')} />)}
      {queryField('error_rate', <Label labelFor="sherlog-dd-errors">Error rate query (0 to 1)</Label>,
        <TextArea key={`errors-${formKey}`} id="sherlog-dd-errors" {...query('error_rate')} />)}
      {queryField('cpu_pct', <Label labelFor="sherlog-dd-cpu">CPU query (per cent of one core)</Label>,
        <TextArea key={`cpu-${formKey}`} id="sherlog-dd-cpu" {...query('cpu_pct')} />)}
      {queryField('memory_mb', <Label labelFor="sherlog-dd-memory">Memory query (MB)</Label>,
        <TextArea key={`memory-${formKey}`} id="sherlog-dd-memory" {...query('memory_mb')} />)}
      <Text size="small">
        Datadog metric queries, each returning one series per service: $service is replaced by the service tag, so by
        {' {$service}'} groups by it. Latency and errors come from APM's trace metrics of HTTP server spans named
        http.request: put your framework's span name in its place (such as servlet.request, express.request or
        flask.request). CPU and memory come from the Agent's container check. Narrow {'{*}'} to your system, such as
        {' {env:prod}'}: Sherlog reads at most 80 services.
      </Text>
      <Field label={<Label labelFor="sherlog-dd-versions">Versions query (optional)</Label>} problem={problems.datadogVersions}
        about={`The requests each version served, by {$service,version}. After a verdict, Sherlog names a version of that service first seen in the ${LOOK_BACK_MINUTES} minutes before the outage began, from the version tag of Unified Service Tagging. Leave it empty to look for none.`}>
        <TextArea key={`versions-${formKey}`} id="sherlog-dd-versions" defaultValue={draft.versions} isMonospaced
          isInvalid={!!problems.datadogVersions} onChange={(e) => set({ versions: e.target.value })} />
      </Field>
      <Field label={<Label labelFor="sherlog-dd-calls">Which service calls which (optional)</Label>} problem={problems.datadogCalls}
        about={'JSON: each service and the services it calls, such as {"frontend": ["cart"], "cart": []}, as your APM service '
          + 'map shows them. Without it Sherlog still finds the service that went wrong, but cannot tell a cause from a service it slowed down.'}>
        <TextArea key={`calls-${formKey}`} id="sherlog-dd-calls" defaultValue={draft.calls} isMonospaced
          isInvalid={!!problems.datadogCalls} onChange={(e) => set({ calls: e.target.value })} />
      </Field>
    </>
  );
}
