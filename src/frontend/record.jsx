import React, { useEffect, useState } from 'react';
import { Button, CodeBlock, Inline, SectionMessage, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';

/** What src/record.js answers: record:check (the check, in words), record:export (the file attached) and record:key.
    @typedef {{ error?: string, ok?: boolean, count?: number, entry?: number, why?: string, head?: string, fingerprint?: string, words?: string }} RecordCheck
    @typedef {{ error?: string, attached?: string, words?: string }} RecordExport
    @typedef {{ error?: string, publicKey?: string, fingerprint?: string }} RecordKeyAnswer */

const NO_ANSWER = 'No answer from Sherlog. Try again in a minute.';
const VERIFY = 'Anyone can check it outside Jira with scripts/verify-record.mjs and the public key in Sherlog settings.';
const ABOUT = 'The incident record: Sherlog writes every decisive step on an incident (the investigation, its verdict, the '
  + 'rollback request, the fix check, a sign-off without it, the resolve gate and the deploy guard deciding) to a record '
  + "in this app's storage, each entry linked to the one before by its SHA-256 and signed with this site's Ed25519 key. "
  + 'The private key is a Forge secret, made here and never shown; anyone with the public key below can check a record '
  + 'exported from the Sherlog panel, outside Jira.';

const lineOf = (c) => (c.error ? 'Record: Sherlog could not read it just now.'
  : `Record: ${c.count} ${c.count === 1 ? 'entry' : 'entries'}, intact`);

/** The incident's signed record under the verdict: one line, how many entries and that they are intact (or which
    one fails, as a warning), with "Check the record" (the check again, in full words) and "Export the record" (a
    file attached to the incident). Nothing shows before the first entry. */
export function RecordLine() {
  const [check, setCheck] = useState(/** @type {RecordCheck | null} */ (null));
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    invoke('record:check').then(setCheck).catch(() => setCheck(null));
  }, []);

  /** Ask the server, then say its answer in words. */
  const ask = async (key, words) => {
    setBusy(true);
    const r = await invoke(key).catch(() => null);
    setBusy(false);
    setNote(!r ? NO_ANSWER : r.error || words(r));
    return r;
  };
  const recheck = async () => {
    const r = /** @type {RecordCheck | null} */ (await ask('record:check', (c) => c.words));
    if (r && !r.error) setCheck(r);
  };
  const exportIt = () => ask('record:export', (/** @type {RecordExport} */ r) => `Attached to this incident as ${r.attached}. ${VERIFY}`);

  if (!check || (!check.error && !check.count)) return null;
  return (
    <Stack space="space.050">
      {check.ok === false ? (
        <SectionMessage appearance="warning" title="Record not intact"><Text>{check.words}</Text></SectionMessage>
      ) : <Text size="small">{lineOf(check)}</Text>}
      <Inline space="space.100" shouldWrap>
        <Button appearance="subtle" isDisabled={busy} onClick={recheck}>Check the record</Button>
        <Button appearance="subtle" isDisabled={busy} onClick={exportIt}>Export the record</Button>
      </Inline>
      {note && <Text size="small">{note}</Text>}
    </Stack>
  );
}

/** The settings page's part: what the record is, and this site's public key and its fingerprint, to check an exported
    record with. */
export function RecordKey() {
  const [key, setKey] = useState(/** @type {RecordKeyAnswer | null} */ (null));
  useEffect(() => {
    invoke('record:key').then(setKey).catch(() => setKey({ error: NO_ANSWER }));
  }, []);
  if (!key) return null;
  return (
    <Stack space="space.100">
      <Text>{ABOUT}</Text>
      {key.error ? <Text>{key.error}</Text> : (
        <Stack space="space.050">
          <Text>{`This site's public key (Ed25519, base64), fingerprint ${key.fingerprint}:`}</Text>
          {/* a block of its own, which scrolls by itself on a narrow screen: the key has no place to break */}
          <CodeBlock language="text" text={key.publicKey} />
          <Text size="small">
            It proves an entry was not changed after it was signed by anyone without this site&apos;s key. It does not
            prove what Sherlog read from your monitoring was true.
          </Text>
        </Stack>
      )}
    </Stack>
  );
}
