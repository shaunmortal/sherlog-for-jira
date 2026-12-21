import React, { useEffect, useState } from 'react';
import { Button, Inline, Label, Link, SectionMessage, Select, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';
import { expectedLine, fixLine } from '../report.js';
import { nextRollbackOf, wrongFirstOf } from '../rollback.js';
import { FirstLook } from './evidence.jsx';
import { SignOff } from './signoff.jsx';
import { DecisionLine, HowSure, VerdictChecks } from './verdict.jsx';
import { anywayRequest, nextStepOf } from './verdict-words.js';

/** One of the loop's calls, with a busy flag. `apply` turns a good reply into the updated run; any other reply
    shows its error, or `fallback`. */
function useCall(run, onChange, fallback) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const call = async (name, payload, apply) => {
    setBusy(true);
    setNote(null);
    const r = await invoke(name, { ...payload, shown: run.requestId }).catch(() => null);
    setBusy(false);
    const next = r ? apply(r) : null;
    if (next) onChange((now) => ({ ...(now?.requestId === run.requestId ? now : run), ...next })); // what changed meanwhile stays
    else setNote(r?.error || fallback);
  };
  return { busy, note, call };
}

/** Nothing stood out, so Claude was not asked: a person who knows there is an outage has it investigate anyway, on
    the same telemetry. The run that starts replaces this one, which stays under the earlier runs. */
function Anyway({ run, onChange }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  const investigate = async () => {
    setBusy(true);
    const r = /** @type {{ phase?: string, refused?: string }} */ (await invoke('start', anywayRequest(run)).catch(() => null));
    setBusy(false);
    if (r?.phase && !r.refused) onChange(r);
    else setNote(r?.refused || 'The investigation could not be started. Try again in a minute.');
  };
  return (
    <Stack space="space.100">
      <DecisionLine run={run}>
        <Button appearance="primary" isDisabled={busy} onClick={investigate}>{busy ? 'Starting…' : 'Investigate with Claude anyway'}</Button>
      </DecisionLine>
      <Text>If this is an outage, Claude investigates the same 10 minutes with read-only tools, and plain code checks every call it cites. If it began before those 10 minutes, their healthy minutes already hold it: investigate again with the time it started instead.</Text>
      {note && <Text>{note}</Text>}
      <FirstLook firstLook={run.firstLook} final />
    </Stack>
  );
}

const NOT_FILED = 'The request could not be filed. Try again in a minute.';

/** A filed rollback request's answer as what it changes on the run: its key; the service, when it is not simply the
    root cause named; the list written before the first rollback; and, for a request after a rollback that did not
    stop the outage, the rollbacks before it, with the fix check starting over. */
const filedOf = (r) => (r.key ? { rollbackKey: r.key, ...(r.service ? { rollbackOf: r.service } : {}),
  ...(r.expected ? { expected: r.expected, expectedEntry: r.expectedEntry } : {}), ...(r.tried ? { tried: r.tried, fixCheck: undefined } : {}) } : null);

/** File the rollback through the team's own change process. */
function RequestRollback({ run, onChange }) {
  const { busy, note, call } = useCall(run, onChange, NOT_FILED);
  const request = () => call('rollback', undefined, filedOf);
  return (
    <Stack space="space.100">
      <DecisionLine run={run}>
        <Button appearance="primary" isDisabled={busy} onClick={request}>{busy ? 'Filing…' : 'Request a rollback'}</Button>
      </DecisionLine>
      <Text>{`This files a request to roll back ${run.verdict.answer} through your change process, with the evidence. Sherlog changes nothing itself: a person approves.`}</Text>
      {note && <Text>{note}</Text>}
    </Stack>
  );
}

/** After the team's rollback: read the monitoring again and see whether the outage stopped. */
function VerifyFix({ run, onChange }) {
  const { busy, note, call } = useCall(run, onChange, 'The fix could not be checked. Try again in a minute.');
  // the reply also carries the charted reading with its outline after the rollback, when the store gave one
  const verify = () => call('verifyFix', undefined, (r) => (r.fixCheck ? { fixCheck: r.fixCheck, reading: r.reading ?? run.reading } : null));
  // a rollback that did not stop the outage said where to look next: one click files that request, and the check starts over
  const next = nextRollbackOf(run);
  const filing = useCall(run, onChange, NOT_FILED);
  const requestNext = () => filing.call('rollback', { next: true }, filedOf);
  return (
    <Stack space="space.100">
      <DecisionLine run={run}>
        {next && <Button appearance="primary" isDisabled={busy || filing.busy} onClick={requestNext}>{filing.busy ? 'Filing…' : `Request a rollback of ${next}`}</Button>}
        <Button appearance={next ? 'default' : 'primary'} isDisabled={busy || filing.busy} onClick={verify}>{busy ? 'Checking…' : run.fixCheck ? 'Check again' : 'Verify the fix'}</Button>
      </DecisionLine>
      {next && <Text>{`The rollback of ${run.fixCheck.service} did not stop the outage. One click files the next request, for ${next}, where its fix check says to look${run.expected?.length ? '; what fixed will look like was written before the first rollback, and still stands' : ''}.`}</Text>}
      {filing.note && <Text>{filing.note}</Text>}
      <Text>{run.demo ? 'Sherlog replays the demo outage with the service rolled back and checks whether the outage stops.' : 'When the rollback is done, Sherlog reads your monitoring again and checks whether the outage stopped.'}</Text>
      <Text size="small">{`Sherlog also checks by itself when ${run.rollbackKey} is moved to a done status. That can take a few minutes: open this incident again to see it.`}</Text>
      {note && <Text>{note}</Text>}
    </Stack>
  );
}

/** The space picked before anyone picks: the one this site's last review went to, when this person can see it, else
    the only one there is. */
const firstSpace = (spaces, last) => (spaces.some((sp) => sp.id === last) ? last : spaces.length === 1 ? spaces[0].id : null);

/** The post-incident review: written once into a Confluence space the person picks, then linked. */
function Review({ run, onChange }) {
  const [spaces, setSpaces] = useState(null);
  const [spaceId, setSpaceId] = useState(null);
  const [error, setError] = useState(null);
  const { busy, note, call } = useCall(run, onChange, 'The review could not be written.');
  useEffect(() => {
    invoke('spaces').then((/** @type {{ spaces?: { id: string, key: string, name: string }[], last?: string, error?: string }} */ r) => {
      if (!r?.spaces) return setError(r?.error);
      setSpaces(r.spaces);
      return setSpaceId(firstSpace(r.spaces, r.last));
    }).catch(() => setError('Confluence could not be reached.'));
  }, []);
  const write = () => call('pir', { spaceId }, (r) => (r.url ? { pirUrl: r.url } : null));
  const options = (spaces || []).map((sp) => ({ label: `${sp.name} (${sp.key})`, value: sp.id }));
  // the button comes under the field that enables it, never above it: a form reads top to bottom
  return (
    <Stack space="space.100">
      <DecisionLine run={run} />
      <Text>Sherlog writes the post-incident review from this investigation into a Confluence space you pick, and links it here.</Text>
      {(error || note) && <Text>{error || note}</Text>}
      {spaces && (
        <>
          <Label labelFor="sherlog-space">Confluence space</Label>
          <Select inputId="sherlog-space" options={options} placeholder="Pick the Confluence space for the review"
            value={options.find((o) => o.value === spaceId) ?? null} onChange={(o) => setSpaceId(o?.value)} />
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Button appearance="primary" isDisabled={!spaceId || busy} onClick={write}>{busy ? 'Writing…' : 'Write the review'}</Button>
            {!spaceId && <Text size="small">Pick a space above to write the review.</Text>}
          </Inline>
        </>
      )}
    </Stack>
  );
}

/** What checking the fix found, as a message: verified; the outage's symptoms stopped, not verified, with something
    still abnormal elsewhere to look at; or not cleared.
    @returns {{ appearance: 'success' | 'information' | 'warning', title: string }} */
function fixMessage(fix) {
  if (fix.cleared) return { appearance: 'success', title: 'The fix is verified' };
  return fix.partly ? { appearance: 'information', title: "The outage's symptoms stopped" }
    : { appearance: 'warning', title: 'The fix did not clear it' };
}

/** What the loop has done so far: the rollback request, what checking the fix found, and the review. */
function DoneSoFar({ run }) {
  return (
    <>
      {run.pirUrl && <Link href={run.pirUrl} openNewTab>Open the post-incident review in Confluence</Link>}
      {(run.tried ?? []).map((t) => (
        <Text key={t.rollbackKey}>{`Rolled back first: ${t.service} (`}<Link href={`/browse/${t.rollbackKey}`}>{t.rollbackKey}</Link>). The outage went on.</Text>
      ))}
      {run.rollbackKey && <Text>{run.rollbackOf ? `Rollback of ${run.rollbackOf} requested: ` : 'Rollback requested: '}<Link href={`/browse/${run.rollbackKey}`}>{run.rollbackKey}</Link>, linked to this incident.</Text>}
      {run.rollbackKey && !run.fixCheck && run.expected?.length > 0 && <Text size="small">{expectedLine(run.expected, run.expectedEntry)}</Text>}
      {run.fixCheck && (
        <SectionMessage {...fixMessage(run.fixCheck)}>
          <Text>{fixLine(run.fixCheck)}</Text>
        </SectionMessage>
      )}
    </>
  );
}

/** The head of the verdict, above its tabs. First the verdict's one line with the incident loop's one next step as its
    one primary button (request a rollback or verify the fix in the line itself; write the review under the space it
    is written to), what that step does, and the checks the verdict passed. Then the deploy, what the loop has done so
    far, how sure and from what (closed), and the quiet actions side by side: skip to the review, resolve without the
    fix check. `automatic` says why the run started with nobody pressing a button. */
export function NextStep({ run, onChange, automatic = null }) {
  const [skipped, setSkipped] = useState(false); // the team goes straight to the review: no rollback, or not yet
  const [replaying, setReplaying] = useState(false);
  const [whatIf, setWhatIf] = useState(null); // a demo incident's wrong rollback, replayed: shown here and kept nowhere
  const step = skipped ? (run.pirUrl ? 'done' : 'review') : nextStepOf(run);
  // on a demo incident with no request yet, the replayed wrong rollback can be filed for real, to follow the whole loop
  const filing = useCall(run, onChange, NOT_FILED);
  const wrongFirst = () => filing.call('rollback', { wrongFirst: true }, (r) => {
    if (r.key) setWhatIf(null);
    return filedOf(r);
  });
  const replay = async () => {
    setReplaying(true);
    const r = /** @type {{ whatIf?: object, error?: string }} */ (await invoke('wrongRollback').catch(() => null));
    setReplaying(false);
    setWhatIf(r?.whatIf ? { fix: r.whatIf } : { error: r?.error || 'The replay could not be run. Try again in a minute.' });
  };
  const quiet = [
    ['anyway', 'rollback', 'verify'].includes(step) && <Button key="skip" appearance="subtle" onClick={() => setSkipped(true)}>Skip to the post-incident review</Button>,
    run.demo && run.verdict?.answer && <Button key="replay" appearance="subtle" isDisabled={replaying} onClick={replay}>{replaying ? 'Replaying…' : 'Demo: replay a wrong rollback'}</Button>,
  ].filter(Boolean);
  return (
    <Stack space="space.100">
      {step === 'anyway' && <Anyway run={run} onChange={onChange} />}
      {step === 'rollback' && <RequestRollback run={run} onChange={onChange} />}
      {step === 'verify' && <VerifyFix run={run} onChange={onChange} />}
      {step === 'review' && <Review run={run} onChange={onChange} />}
      {step === 'done' && <DecisionLine run={run} />}
      <VerdictChecks run={run} />
      <DoneSoFar run={run} />
      {whatIf?.fix && (
        <SectionMessage appearance="information" title={`Demo: had ${whatIf.fix.service} been rolled back instead`}>
          <Text>{fixLine(whatIf.fix)}</Text>
          <Text size="small">A replay on the demo store, to show what a rollback of the wrong service looks like. It is not this incident's fix check, and nothing is kept.</Text>
        </SectionMessage>
      )}
      {whatIf?.fix && wrongFirstOf(run) === whatIf.fix.service && (
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Button isDisabled={filing.busy} onClick={wrongFirst}>{filing.busy ? 'Filing…' : `Demo: roll back ${whatIf.fix.service} first, for real`}</Button>
          <Text size="small">Files this wrong rollback on the demo incident, to follow the loop: the fix check, where to look next, and the next request.</Text>
        </Inline>
      )}
      {filing.note && <Text>{filing.note}</Text>}
      {whatIf?.error && <Text>{whatIf.error}</Text>}
      <HowSure run={run} automatic={automatic} />
      <SignOff run={run}>{quiet.length ? quiet : null}</SignOff>
    </Stack>
  );
}
