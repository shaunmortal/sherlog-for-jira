import React, { useEffect, useState } from 'react';
import { Button, Code, CodeBlock, Inline, Label, SectionMessage, Stack, Text, Textfield } from '@forge/react';
import { invoke } from '@forge/bridge';

/** What src/intake.js answers: intake:get, then intake:save and intake:secret (the secret, this once).
    @typedef {{ error?: string, url?: string | null, projectKey?: string | null, secretAt?: number | null, secret?: string, unread?: boolean }} IntakeAnswer */

// the path of the file Alertmanager reads the secret from, on the team's own machine; no secret is written here
// nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
const SECRET_FILE = '/etc/alertmanager/sherlog-intake-secret';
const ABOUT = "Alert intake: Alertmanager, Grafana alerting or scripts/push-incident.mjs send alerts, and incidents' 10 minutes, "
  + 'straight to Sherlog inside Atlassian, with no Jira API token. A firing alert group files one incident in the project '
  + 'below, investigated as any new incident is; a sherlog-incident/1 document is attached and investigated as an attached '
  + 'file is; the 10 minutes after a rollback check the fix.';
const ROTATES = 'Rotating makes a new one, and the old one stops working at once.';

/** Alertmanager's receiver for the intake, to paste into alertmanager.yml: the secret is read from a file, never here. */
const receiverOf = (url) => ['receivers:', '  - name: sherlog', '    webhook_configs:', `      - url: ${url}`, '        send_resolved: true',
  '        http_config:', '          authorization:', '            type: Bearer', `            credentials_file: ${SECRET_FILE}`].join('\n');
const pushOf = (url) => 'export SHERLOG_INTAKE_SECRET=...   # the secret, from where you keep it\n'
  + `npm run push-incident -- --store http://prometheus:9090 --preset kubernetes --to-webtrigger ${url}`;
const when = (at) => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** The alert intake's part of the settings page: its address, the project for new incidents, the secret (made here,
    shown once, rotatable) and what to paste into Alertmanager. `first`: the Forge-only edition, whose way in it is. */
export function AlertIntake({ first }) {
  const [kept, setKept] = useState(/** @type {IntakeAnswer | null} */ (null));
  const [project, setProject] = useState('');
  const [secret, setSecret] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);

  useEffect(() => {
    invoke('intake:get').then((/** @type {IntakeAnswer} */ r) => {
      if (r?.error) setNote({ appearance: 'error', title: 'The alert intake could not be read', text: r.error });
      setKept(r?.error ? {} : r);
      setProject(r?.projectKey ?? '');
    }).catch(() => setKept({ unread: true })); // unread is not "none made": nothing here may replace a secret in use
  }, []);

  /** Ask the server; its error, or none, as a message. */
  const ask = async (key, payload) => {
    setBusy(true);
    const r = /** @type {IntakeAnswer | null} */ (await invoke(key, payload).catch(() => null));
    setBusy(false);
    if (!r || r.error) setNote({ appearance: 'error', title: 'Not saved', text: r?.error || 'No answer from Sherlog. Try again.' });
    return r && !r.error ? r : null;
  };
  const saveProject = async () => {
    const r = await ask('intake:save', { project: project.trim() });
    if (r) setNote({ appearance: 'success', title: 'Saved', text: `New incidents from the alert intake are filed in ${r.projectKey}.` });
  };
  const makeSecret = async () => {
    const r = await ask('intake:secret');
    if (!r) return;
    setSecret(r.secret);
    setKept({ ...kept, secretAt: r.secretAt });
    setNote(null);
  };

  if (!kept) return null;
  if (kept.unread) return <SectionMessage appearance="error" title="The alert intake could not be read"><Text>Open this page again in a minute. Nothing was changed.</Text></SectionMessage>;
  return (
    <Stack space="space.100">
      <Text>{`${first ? "This edition's way in. " : ''}${ABOUT}`}</Text>
      {kept.url ? (
        <Stack space="space.050">
          <Text>Address, to POST to:</Text>
          <Code>{kept.url}</Code>
        </Stack>
      ) : <Text>Sherlog could not get its address from Forge just now. Open this page again in a minute.</Text>}
      <Stack space="space.050">
        <Label labelFor="sherlog-intake-project">Project for new incidents</Label>
        <Inline space="space.100" alignBlock="center">
          <Textfield id="sherlog-intake-project" defaultValue={kept.projectKey ?? ''} placeholder="OPS" onChange={(e) => setProject(e.target.value)} />
          <Button isDisabled={busy} onClick={saveProject}>Save the project</Button>
        </Inline>
      </Stack>
      <Text>{kept.secretAt ? `Secret: made ${when(kept.secretAt)}. ${ROTATES}` : 'No secret yet: the intake refuses everything until you make one.'}</Text>
      <Inline space="space.100">
        <Button isDisabled={busy} onClick={makeSecret}>{kept.secretAt ? 'Rotate the secret' : 'Make the secret'}</Button>
      </Inline>
      {secret && (
        <SectionMessage appearance="warning" title="Copy the secret now: Sherlog shows it once">
          <Code>{secret}</Code>
          <Text>
            Keep it where Alertmanager reads it (the file in the receiver below), or in SHERLOG_INTAKE_SECRET for
            scripts/push-incident.mjs. Callers send it as Authorization: Bearer and the secret.
          </Text>
        </SectionMessage>
      )}
      {note && <SectionMessage appearance={note.appearance} title={note.title}><Text>{note.text}</Text></SectionMessage>}
      {kept.url && (
        <Stack space="space.050">
          <Text>Alertmanager: add this receiver, and route the alerts that open incidents to it. It reads the secret from the file it names.</Text>
          <CodeBlock language="yaml" text={receiverOf(kept.url)} />
          <Text>
            From inside your network, for a store Sherlog cannot reach: an incident&apos;s 10 minutes (with --issue and its key for an
            incident already filed, and --after too after the rollback).
          </Text>
          <CodeBlock language="bash" text={pushOf(kept.url)} />
        </Stack>
      )}
    </Stack>
  );
}
