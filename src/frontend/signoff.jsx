import React, { useEffect, useState } from 'react';
import { Button, Heading, Inline, Label, SectionMessage, Stack, Text, TextArea } from '@forge/react';
import { invoke } from '@forge/bridge';
import { MIN_REASON, needsFixCheck } from '../gate.js';

/** "Resolve without the fix check": where an admin keeps incidents open until Sherlog's fix check clears, a person
    signs off with a reason instead. Shown only while Sherlog waits on that check. `children`, the verdict's other
    quiet actions, share one row with its button, so they never sit as lines of their own between sections. */
export function SignOff({ run, children = null }) {
  const waiting = needsFixCheck(run);
  const [signoff, setSignoff] = useState(null);
  const [separate, setSeparate] = useState(false); // the admin requires someone else to resolve after a sign-off
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(''); // the field is uncontrolled, so fast typing is never dropped
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  useEffect(() => {
    if (!waiting) return;
    invoke('signoff:get').then((/** @type {{ signoff: { by: string | null, at: number, reason: string } | null, separate?: boolean }} */ r) => {
      setSignoff(r?.signoff ?? null);
      setSeparate(r?.separate === true);
    }).catch(() => setSignoff(null));
  }, [waiting, run.requestId]);
  const row = (button = null) => ((children || button) ? <Inline space="space.100" shouldWrap>{children}{button}</Inline> : null);
  if (!waiting) return row();
  if (signoff) {
    return (
      <Stack space="space.100">
        {row()}
        <SectionMessage appearance="information" title="Signed off without the fix check">
          <Text>{`${signoff.by || 'Someone'}, ${new Date(signoff.at).toLocaleString()}: “${signoff.reason}”`}</Text>
          {separate && <Text>Someone other than the person who signed off must resolve it: your Jira admin requires it.</Text>}
        </SectionMessage>
      </Stack>
    );
  }
  if (!open) return row(<Button appearance="subtle" onClick={() => setOpen(true)}>Resolve without the fix check</Button>);
  const send = async () => {
    setBusy(true);
    setNote(null);
    const r = await invoke('signoff', { reason, shown: run.requestId }).catch(() => null);
    setBusy(false);
    if (r?.signoff) setSignoff(r.signoff);
    else setNote(r?.error || 'The sign-off could not be saved. Try again in a minute.');
  };
  return (
    <Stack space="space.100">
      {row()}
      <Heading as="h4">Resolve without the fix check</Heading>
      <Text>If your workflow keeps incidents open until Sherlog's fix check clears, your sign-off lets this one be resolved. Your reason is posted here as an internal comment, in your name.</Text>
      {separate && <Text>Someone other than you must then resolve it: your Jira admin requires it.</Text>}
      <Label labelFor="sherlog-signoff-reason">Why resolve without it?</Label>
      <TextArea id="sherlog-signoff-reason" defaultValue="" onChange={(e) => setReason(e.target.value)} />
      <Text size="small">{`A sentence is enough: at least ${MIN_REASON} characters.`}</Text>
      {note && <Text>{note}</Text>}
      <Button appearance="warning" isDisabled={busy || reason.trim().length < MIN_REASON} onClick={send}>{busy ? 'Signing off…' : 'Sign off'}</Button>
    </Stack>
  );
}
