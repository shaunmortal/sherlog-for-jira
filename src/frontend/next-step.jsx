import React, { useEffect, useState } from 'react';
import { Button, Heading, Label, Link, SectionMessage, Select, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';
import { fixLine } from '../report.js';
import { nextStepOf } from './verdict-words.js';

const TITLES = {
  rollback: 'Next step: request a rollback',
  verify: 'Next step: verify the fix',
  review: 'Next step: write the post-incident review',
  done: 'Done: the review is written',
};

/** One of the loop's calls, with a busy flag. `apply` turns a good reply into the updated run; any other reply
    shows its error, or `fallback`. */
function useCall(run, onChange, fallback) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const call = async (name, payload, apply) => {
    setBusy(true);
    setNote(null);
    const r = await invoke(name, payload).catch(() => null);
    setBusy(false);
    const next = r ? apply(r) : null;
    if (next) onChange({ ...run, ...next });
    else setNote(r?.error || fallback);
  };
  return { busy, note, call };
}

/** File the rollback through the team's own change process. */
function RequestRollback({ run, onChange }) {
  const { busy, note, call } = useCall(run, onChange, 'The request could not be filed. Try again in a minute.');
  const request = () => call('rollback', undefined, (r) => (r.key ? { rollbackKey: r.key } : null));
  return (
    <Stack space="space.100">
      <Text>File a request to roll back {run.verdict.answer}, with this evidence, through your change process. Sherlog changes nothing itself; a person approves.</Text>
      {note && <Text>{note}</Text>}
      <Button appearance="primary" isDisabled={busy} onClick={request}>{busy ? 'Filing…' : `Request a rollback of ${run.verdict.answer}`}</Button>
    </Stack>
  );
}

/** After the team's rollback: read the monitoring again and see whether the outage stopped. */
function VerifyFix({ run, onChange }) {
  const { busy, note, call } = useCall(run, onChange, 'The fix could not be checked. Try again in a minute.');
  // the reply also carries the charted reading with its outline after the rollback, when the store gave one
  const verify = () => call('verifyFix', undefined, (r) => (r.fixCheck ? { fixCheck: r.fixCheck, reading: r.reading ?? run.reading } : null));
  return (
    <Stack space="space.100">
      <Text>{run.demo ? 'Sherlog replays the demo outage with the service rolled back and checks whether the outage stops.' : 'When the rollback is done, Sherlog reads your monitoring again and checks whether the outage stopped.'}</Text>
      <Text size="small">{`Sherlog also checks by itself when ${run.rollbackKey} is moved to a done status. That can take a few minutes; open this incident again to see it.`}</Text>
      {note && <Text>{note}</Text>}
      <Button appearance="primary" isDisabled={busy} onClick={verify}>{busy ? 'Checking…' : run.fixCheck ? 'Check again' : 'Verify the fix'}</Button>
    </Stack>
  );
}

/** The post-incident review: written once into a Confluence space the person picks, then linked. */
function Review({ run, onChange }) {
  const [spaces, setSpaces] = useState(null);
  const [spaceId, setSpaceId] = useState(null);
  const [error, setError] = useState(null);
  const { busy, note, call } = useCall(run, onChange, 'The review could not be written.');
  useEffect(() => {
    invoke('spaces').then((/** @type {{ spaces?: { id: string, key: string, name: string }[], error?: string }} */ r) => (r?.spaces ? setSpaces(r.spaces) : setError(r?.error))).catch(() => setError('Confluence could not be reached.'));
  }, []);
  const write = () => call('pir', { spaceId }, (r) => (r.url ? { pirUrl: r.url } : null));
  return (
    <Stack space="space.100">
      <Text>Sherlog writes the review from this investigation into a Confluence space you pick, and links it here.</Text>
      {(error || note) && <Text>{error || note}</Text>}
      {spaces && (
        <>
          <Label labelFor="sherlog-space">Confluence space</Label>
          <Select inputId="sherlog-space" options={spaces.map((sp) => ({ label: `${sp.name} (${sp.key})`, value: sp.id }))}
            onChange={(o) => setSpaceId(o?.value)} />
          <Button appearance="primary" isDisabled={!spaceId || busy} onClick={write}>{busy ? 'Writing…' : 'Write it in Confluence'}</Button>
        </>
      )}
    </Stack>
  );
}

/** What the loop has done so far: the rollback request, what checking the fix found, and the review. */
function DoneSoFar({ run }) {
  return (
    <>
      {run.pirUrl && <Link href={run.pirUrl} openNewTab>Open the post-incident review in Confluence</Link>}
      {run.rollbackKey && <Text>Rollback requested: <Link href={`/browse/${run.rollbackKey}`}>{run.rollbackKey}</Link>, linked to this incident.</Text>}
      {run.fixCheck && (
        <SectionMessage appearance={run.fixCheck.cleared ? 'success' : 'warning'}
          title={run.fixCheck.cleared ? 'The fix is verified' : 'The fix did not clear it'}>
          <Text>{fixLine(run.fixCheck)}</Text>
        </SectionMessage>
      )}
    </>
  );
}

/** The incident loop's one next step, as one primary button: request a rollback, verify the fix, write the review. */
export function NextStep({ run, onChange }) {
  const [skipped, setSkipped] = useState(false); // the team goes straight to the review: no rollback, or not yet
  const step = skipped ? (run.pirUrl ? 'done' : 'review') : nextStepOf(run);
  return (
    <Stack space="space.100">
      <Heading as="h4">{TITLES[step]}</Heading>
      <DoneSoFar run={run} />
      {step === 'rollback' && <RequestRollback run={run} onChange={onChange} />}
      {step === 'verify' && <VerifyFix run={run} onChange={onChange} />}
      {step === 'review' && <Review run={run} onChange={onChange} />}
      {(step === 'rollback' || step === 'verify') && (
        <Button appearance="subtle" onClick={() => setSkipped(true)}>Skip to the post-incident review</Button>
      )}
    </Stack>
  );
}
