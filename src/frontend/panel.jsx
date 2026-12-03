import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  AdfRenderer, Button, Heading, Inline, Label, Link, ProgressTracker, SectionMessage, Select, Spinner, Stack, Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { toAdf } from '../report.js';
import { feedbackLine } from '../feedback.js';
import { fixLine } from '../report.js';
import { canRequestRollback } from '../rollback.js';
import { toRow } from '../dashboard.js';
import { windowEnd } from '../settings.js';

const STARTED = [['Just now', 0], ['About 15 minutes ago', 15], ['About 30 minutes ago', 30], ['About an hour ago', 60],
  ['About 2 hours ago', 120]].map(([label, value]) => ({ label, value }));

const POLL_MS = 3000;
const STALE_MS = 8 * 60 * 1000; // as the resolver: a run with no progress for this long has stopped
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
  const verify = async () => {
    setBusy(true);
    const r = await invoke('verifyFix');
    setBusy(false);
    if (r?.fixCheck) onChange({ ...run, fixCheck: r.fixCheck });
    else setNote(r?.error || 'The fix could not be checked.');
  };
  if (run.rollbackKey) {
    return (
      <Stack space="space.100">
        <Text>Rollback requested: <Link href={`/browse/${run.rollbackKey}`}>{run.rollbackKey}</Link>, linked to this incident.</Text>
        {run.fixCheck && (
          <SectionMessage appearance={run.fixCheck.cleared ? 'success' : 'warning'}
            title={run.fixCheck.cleared ? 'The fix is verified' : 'The fix did not clear it'}>
            <Text>{fixLine(run.fixCheck)}</Text>
          </SectionMessage>
        )}
        {run.kind === 'monitoring' && !run.fixCheck?.cleared && (
          <Stack space="space.050">
            <Text>When the rollback is done, Sherlog reads your monitoring again and checks whether the outage stopped.</Text>
            {note && <Text>{note}</Text>}
            <Button isDisabled={busy} onClick={verify}>{busy ? 'Checking…' : run.fixCheck ? 'Check again' : 'Verify the fix'}</Button>
          </Stack>
        )}
      </Stack>
    );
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

/** The issue's own investigation first: from the team's monitoring, or a telemetry file attached to it. */
function InvestigateThis({ files, source, onStart }) {
  const [started, setStarted] = useState(STARTED[0]);
  return (
    <Stack space="space.100">
      <Heading as="h4">Investigate this incident</Heading>
      {source === null ? null : source.connected ? (
        <Stack space="space.050">
          <Text>
            Sherlog reads 10 minutes of {source.demo ? "Sherlog's demo store (a simulated shop with an outage each hour)" : 'your monitoring'}, from 5 minutes before the incident started, and investigates them.
            {source.auto ? ' New incidents are investigated this way as they are created.' : ''}
          </Text>
          <Label labelFor="sherlog-started">When did it start?</Label>
          <Select inputId="sherlog-started" options={STARTED} value={started} onChange={(o) => setStarted(o || STARTED[0])} />
          <Button appearance="primary" onClick={() => onStart({ kind: 'monitoring', end: windowEnd(started.value) })}>Investigate from monitoring</Button>
        </Stack>
      ) : (
        <Text>Connect your monitoring and every new incident is investigated as it is created: a Jira admin adds your Prometheus, or Sherlog's demo store, in Jira settings, Apps, Sherlog settings.</Text>
      )}
      {files.map((f) => (
        <Button key={f.id} onClick={() => onStart({ kind: 'upload', attachmentId: f.id })}>Investigate {f.filename}</Button>
      ))}
      {!files.length && (
        <Text size="small">Or attach a telemetry export of the outage (a sherlog-incident/1 JSON file, made from Prometheus) to this issue: Sherlog investigates it by itself.</Text>
      )}
    </Stack>
  );
}

/** Sherlog on its own demo systems, kept apart from the issue's own investigation and behind one button. */
function TrySherlog({ meta, onStart }) {
  const [open, setOpen] = useState(false);
  const [service, setService] = useState(null);
  const [fault, setFault] = useState(null);
  if (!open) {
    return <Button appearance="subtle" onClick={() => setOpen(true)}>Try Sherlog on a demo (no outage of your own needed)</Button>;
  }
  return (
    <Stack space="space.150">
      <Heading as="h4">Try Sherlog on a demo</Heading>
      <Text>These run on Sherlog's own systems, not yours, and report here; what this issue had before stays under Earlier runs.</Text>
      <Button onClick={() => onStart({ kind: 'sample' })}>Investigate a sample outage (about a minute)</Button>
      <Text weight="bold">Or break Sherlog's real eight-service system and watch it prove its answer by rolling it back (about two minutes)</Text>
      {meta && !meta.labOn && <Text>The real-system lab is switched off on the Sherlog server right now.</Text>}
      <Label labelFor="sherlog-service">Service to break</Label>
      <Select inputId="sherlog-service" options={(meta?.services || []).map(option)} onChange={(o) => setService(o?.value)} />
      <Label labelFor="sherlog-fault">Fault</Label>
      <Select inputId="sherlog-fault" options={(meta?.faults || []).map(option)} onChange={(o) => setFault(o?.value)} />
      <Inline space="space.100">
        <Button isDisabled={!service || !fault || !meta?.labOn} onClick={() => onStart({ kind: 'drill', service, fault })}>Break it for real</Button>
        <Button isDisabled={!meta?.labOn} onClick={() => onStart({ kind: 'moriarty' })}>Summon Moriarty</Button>
      </Inline>
    </Stack>
  );
}

/** What earlier runs on this issue found, newest first, so a new run never hides them. */
function EarlierRuns({ runs }) {
  if (!runs?.length) return null;
  return (
    <Stack space="space.050">
      <Heading as="h4">Earlier runs on this issue</Heading>
      {runs.map((r) => {
        const row = toRow(r);
        return <Text key={`${r.updatedAt}-${r.kind}`}>{`${row.what}: ${row.verdict}${row.proof !== 'n/a' ? ` · ${row.proof}` : ''}${r.feedback ? ` · ${row.team}` : ''} · ${new Date(r.updatedAt).toLocaleString()}`}</Text>;
      })}
    </Stack>
  );
}

function App() {
  const [run, setRun] = useState(null);
  const [meta, setMeta] = useState(null);
  const [files, setFiles] = useState([]);
  const [notice, setNotice] = useState(null);
  const [source, setSource] = useState(null);
  const [history, setHistory] = useState([]);
  const refresh = () => invoke('get').then((r) => setRun(isRun(r) ? r : null)).catch((e) => setNotice(e.message));
  const refreshHistory = () => invoke('history').then((h) => setHistory(Array.isArray(h) ? h : [])).catch(() => setHistory([]));

  useEffect(() => {
    refresh();
    refreshHistory();
    invoke('meta').then(setMeta).catch(() => setNotice('Sherlog could not be reached. Try again in a minute.'));
    invoke('attachments').then(setFiles).catch(() => setFiles([]));
    invoke('source:status').then((r) => setSource(r || { connected: false })).catch(() => setSource({ connected: false }));
  }, []);

  const unfinished = isRun(run) && !['done', 'failed'].includes(run.phase);
  const stalled = unfinished && Date.now() - (run.updatedAt || 0) > STALE_MS;
  const working = unfinished && !stalled;
  useEffect(() => {
    if (!working) return undefined;
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [working]);

  const onStart = async (request) => {
    setNotice(null);
    const state = await invoke('start', request);
    if (state?.refused) setNotice(state.refused);
    if (isRun(state)) {
      setRun(state);
      refreshHistory();
    }
  };

  return (
    <Stack space="space.200">
      {notice && <SectionMessage appearance="warning"><Text>{notice}</Text></SectionMessage>}
      {stalled && <SectionMessage appearance="warning"><Text>The last run stopped without finishing. Start it again below.</Text></SectionMessage>}
      {isRun(run) && !stalled && (working ? <Running run={run} /> : <Result run={run} onChange={setRun} />)}
      {!working && (
        <>
          <InvestigateThis files={files} source={source} onStart={onStart} />
          <TrySherlog meta={meta} onStart={onStart} />
          <EarlierRuns runs={history} />
        </>
      )}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
