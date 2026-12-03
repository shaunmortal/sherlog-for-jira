import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  AdfRenderer, Button, Heading, Inline, Label, Link, ProgressTracker, SectionMessage, Select, Spinner, Stack, Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { toAdf } from '../report.js';
import { feedbackLine } from '../feedback.js';
import { canRequestRollback } from '../rollback.js';

const POLL_MS = 3000;
const SAYS = {
  queued: 'Queued. Sherlog starts in a few seconds…',
  recording: 'Eight real services are running in a cloud sandbox with the fault on. Recording their telemetry…',
  investigating: 'Claude is investigating with read-only tools; plain code checks every call it cites…',
  rolling_back: 'Rolling the answer back on the running system to see whether the outage stops…',
};
const option = (value) => ({ label: value, value });
const DRILL_STEPS = [['queued', 'Start'], ['recording', 'Break and record'], ['investigating', 'Investigate'],
  ['rolling_back', 'Roll back for real'], ['done', 'Verdict']];
const UPLOAD_STEPS = [['queued', 'Start'], ['investigating', 'Investigate'], ['done', 'Verdict']];

/** Where the run is, as the tracker's stages: done ones visited, this one current. */
function stages(run) {
  const list = ['upload', 'sample', 'monitoring'].includes(run.kind) ? UPLOAD_STEPS : DRILL_STEPS;
  const at = Math.max(0, list.findIndex(([phase]) => phase === run.phase));
  return list.map(([id, label], i) => ({
    id, label, percentageComplete: i < at ? 100 : 0, status: i < at ? 'visited' : i === at ? 'current' : 'unvisited',
  }));
}
/** Why a run started with nobody pressing a button: a new incident read from monitoring, or an attached file. */
const automatic = (run, verb) => (run.kind === 'monitoring'
  ? `${verb} by itself when the incident was created, from your monitoring.`
  : `${verb} by itself when the telemetry file was attached.`);
// the bridge can hand back {} for "no run yet": only an object with a phase is a run
const isRun = (r) => !!r && typeof r.phase === 'string';

function Running({ run }) {
  return (
    <Stack space="space.150">
      <ProgressTracker items={stages(run)} label="Sherlog's progress" />
      {run.by === 'automation' && <Text>{automatic(run, 'Started')}</Text>}
      {run.taunt && <Text>Moriarty broke something, and says: “{run.taunt}”</Text>}
      <Inline space="space.100" alignBlock="center">
        <Spinner size="small" label="Sherlog is working" />
        <Text>{SAYS[run.phase] || 'Working…'}</Text>
      </Inline>
    </Stack>
  );
}

/** The post-incident review: written once into a Confluence space the person picks, then linked. */
function Review({ run }) {
  const [url, setUrl] = useState(run.pirUrl || null);
  const [spaces, setSpaces] = useState(null);
  const [spaceId, setSpaceId] = useState(null);
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (url) return;
    invoke('spaces').then((r) => (r?.spaces ? setSpaces(r.spaces) : setNote(r?.error))).catch(() => setNote('Confluence could not be reached.'));
  }, []);
  if (url) return <Link href={url} openNewTab>Open the post-incident review in Confluence</Link>;
  const write = async () => {
    setBusy(true);
    const r = await invoke('pir', { spaceId });
    setBusy(false);
    if (r?.url) setUrl(r.url);
    else setNote(r?.error || 'The review could not be written.');
  };
  return (
    <Stack space="space.100">
      <Heading as="h4">Post-incident review</Heading>
      {note && <Text>{note}</Text>}
      {spaces && (
        <>
          <Label labelFor="sherlog-space">Confluence space</Label>
          <Select inputId="sherlog-space" options={spaces.map((sp) => ({ label: `${sp.name} (${sp.key})`, value: sp.id }))}
            onChange={(o) => setSpaceId(o?.value)} />
          <Button isDisabled={!spaceId || busy} onClick={write}>{busy ? 'Writing…' : 'Write it in Confluence'}</Button>
        </>
      )}
    </Stack>
  );
}

/** For an uploaded or sample outage, whose truth Sherlog cannot know: the team says whether it was right. */
function Feedback({ run, onChange }) {
  const [wrong, setWrong] = useState(false);
  const [cause, setCause] = useState(null);
  const [note, setNote] = useState(null);
  // a drill's truth comes from the lab, and the demo store's from the demo: both are shown, so nobody is asked
  if (!['upload', 'sample', 'monitoring'].includes(run.kind) || run.demo) return null;
  if (run.feedback) return <Text>{feedbackLine(run.feedback)}</Text>;
  const send = async (right) => {
    const r = await invoke('feedback', { right, cause });
    if (r?.refused) setNote(r.refused);
    else if (isRun(r)) onChange(r);
  };
  const named = [...(run.verdict?.causes || []).map((c) => c.service), ...(run.verdict?.blast?.abnormal || [])];
  const options = [...new Set(named)].map(option).concat([{ label: 'Something else', value: 'something else' }]);
  return (
    <Stack space="space.100">
      <Heading as="h4">Was Sherlog right?</Heading>
      {note && <Text>{note}</Text>}
      {!wrong ? (
        <Inline space="space.100">
          <Button onClick={() => send(true)}>Yes, that was the cause</Button>
          <Button onClick={() => setWrong(true)}>No</Button>
        </Inline>
      ) : (
        <>
          <Label labelFor="sherlog-real-cause">What was the real cause?</Label>
          <Select inputId="sherlog-real-cause" options={options} onChange={(o) => setCause(o?.value)} />
          <Button appearance="primary" onClick={() => send(false)}>Save</Button>
        </>
      )}
    </Stack>
  );
}

/** The agent's read-only calls and plain code's check of each citation: how the verdict was reached. */
function Evidence({ run }) {
  const [open, setOpen] = useState(false);
  const trail = run.trail || [];
  if (!trail.length) return null;
  const causes = (run.verdict?.causes || []).slice(0, 3);
  return (
    <Stack space="space.100">
      <Button appearance="subtle" onClick={() => setOpen(!open)}>
        {open ? 'Hide how Sherlog got here' : `Show how Sherlog got here (${trail.length} read-only calls, every citation checked)`}
      </Button>
      {open && (
        <Stack space="space.100">
          <Text weight="bold">What the agent looked at</Text>
          {trail.map((c) => <Text key={c.id}>{`${c.id} · ${c.call}: ${c.saw}`}</Text>)}
          <Text weight="bold">What plain code checked</Text>
          {causes.map((c) => (
            <Text key={c.service}>
              {`${c.verified ? '✓' : '✗'} ${c.service} cites ${(c.evidence || []).join(', ') || 'no call'}: ${c.verify_note || (c.verified ? 'verified' : 'rejected')}`}
            </Text>
          ))}
        </Stack>
      )}
    </Stack>
  );
}

/** After a verified answer from telemetry: file the rollback through the team's own change process. */
function RollbackRequest({ run, onChange }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);
  if (run.rollbackKey) {
    return <Text>Rollback requested: <Link href={`/browse/${run.rollbackKey}`}>{run.rollbackKey}</Link>, linked to this incident.</Text>;
  }
  if (!canRequestRollback(run)) return null;
  const request = async () => {
    setBusy(true);
    const r = await invoke('rollback');
    setBusy(false);
    if (r?.key) onChange({ ...run, rollbackKey: r.key });
    else setNote(r?.error || 'The request could not be filed.');
  };
  return (
    <Stack space="space.100">
      <Heading as="h4">Fix it</Heading>
      <Text>File a request to roll back {run.verdict.answer}, with this evidence, through your change process. Sherlog changes nothing itself; a person approves.</Text>
      {note && <Text>{note}</Text>}
      <Button isDisabled={busy} onClick={request}>{busy ? 'Filing…' : `Request a rollback of ${run.verdict.answer}`}</Button>
    </Stack>
  );
}

function Result({ run, onChange }) {
  if (run.phase === 'failed') {
    return <SectionMessage appearance="error" title="The run did not finish"><Text>{run.error}</Text></SectionMessage>;
  }
  return (
    <Stack space="space.100">
      {run.by === 'automation' && <Text>{automatic(run, 'Investigated')}</Text>}
      <AdfRenderer document={toAdf(run)} />
      <Evidence run={run} />
      <Text>
        {run.commented ? 'Also added to this issue as an internal comment.' : run.commentError || ''}
      </Text>
      <Feedback run={run} onChange={onChange} />
      <RollbackRequest run={run} onChange={onChange} />
      <Review run={run} />
    </Stack>
  );
}

function Controls({ meta, files, source, onStart }) {
  const [service, setService] = useState(null);
  const [fault, setFault] = useState(null);
  return (
    <Stack space="space.150">
      <Heading as="h4">Run a live drill</Heading>
      <Text>
        Sherlog breaks its own real eight-service system, investigates, and rolls its answer back for real. About two
        minutes; the verdict comes back here and as an internal comment.
      </Text>
      {meta && !meta.labOn && <Text>The real-system lab is switched off on the Sherlog server right now.</Text>}
      <Label labelFor="sherlog-service">Service to break</Label>
      <Select inputId="sherlog-service" options={(meta?.services || []).map(option)} onChange={(o) => setService(o?.value)} />
      <Label labelFor="sherlog-fault">Fault</Label>
      <Select inputId="sherlog-fault" options={(meta?.faults || []).map(option)} onChange={(o) => setFault(o?.value)} />
      <Inline space="space.100">
        <Button appearance="primary" isDisabled={!service || !fault || !meta?.labOn}
          onClick={() => onStart({ kind: 'drill', service, fault })}>Break it for real</Button>
        <Button isDisabled={!meta?.labOn} onClick={() => onStart({ kind: 'moriarty' })}>Summon Moriarty</Button>
      </Inline>
      <Heading as="h4">Investigate from your monitoring</Heading>
      {source === null ? null : source.connected ? (
        <Stack space="space.050">
          <Text>
            Sherlog reads the last 10 minutes from {source.demo ? "Sherlog's demo store (a simulated shop, this hour's outage)" : 'your monitoring store'} and investigates them.
            {source.auto ? ' New incidents are investigated this way as they are created.' : ''}
          </Text>
          <Button appearance="primary" onClick={() => onStart({ kind: 'monitoring' })}>Investigate from monitoring</Button>
        </Stack>
      ) : (
        <Text>Not connected yet: a Jira admin can connect your Prometheus, or Sherlog's demo store, in Jira settings, Apps, Sherlog settings. New incidents are then investigated as they are created.</Text>
      )}
      <Heading as="h4">Investigate an outage's telemetry</Heading>
      <Text>
        Try a recorded outage of an online shop: checkout is slow and many services look red. About a minute, no file
        needed.
      </Text>
      <Button onClick={() => onStart({ kind: 'sample' })}>Investigate a sample outage</Button>
      {files.length
        ? files.map((f) => (
          <Button key={f.id} onClick={() => onStart({ kind: 'upload', attachmentId: f.id })}>Investigate {f.filename}</Button>
        ))
        : (
          <Stack space="space.050">
            <Text>Or attach your own outage, a sherlog-incident/1 JSON export (from Prometheus), to this issue: Sherlog investigates it by itself, and it appears here.</Text>
            <Link href="https://sherlog-jade.vercel.app/static/samples/checkout-outage.json" openNewTab>Download the sample file to try attaching it</Link>
          </Stack>
        )}
    </Stack>
  );
}

function App() {
  const [run, setRun] = useState(null);
  const [meta, setMeta] = useState(null);
  const [files, setFiles] = useState([]);
  const [notice, setNotice] = useState(null);
  const [source, setSource] = useState(null);
  const refresh = () => invoke('get').then((r) => setRun(isRun(r) ? r : null)).catch((e) => setNotice(e.message));

  useEffect(() => {
    refresh();
    invoke('meta').then(setMeta).catch(() => setNotice('Sherlog could not be reached. Try again in a minute.'));
    invoke('attachments').then(setFiles).catch(() => setFiles([]));
    invoke('source:status').then((r) => setSource(r || { connected: false })).catch(() => setSource({ connected: false }));
  }, []);

  const working = isRun(run) && !['done', 'failed'].includes(run.phase);
  useEffect(() => {
    if (!working) return undefined;
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [working]);

  const onStart = async (request) => {
    setNotice(null);
    const state = await invoke('start', request);
    if (state?.refused) setNotice(state.refused);
    if (isRun(state)) setRun(state);
  };

  return (
    <Stack space="space.200">
      {notice && <SectionMessage appearance="warning"><Text>{notice}</Text></SectionMessage>}
      {isRun(run) && (working ? <Running run={run} /> : <Result run={run} onChange={setRun} />)}
      {!working && <Controls meta={meta} files={files} source={source} onStart={onStart} />}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
