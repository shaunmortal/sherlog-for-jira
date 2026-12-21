import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Button, Heading, Inline, Label, ProgressTracker, SectionMessage, Select, Spinner, Stack, Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { feedbackLine } from '../feedback.js';
import { toRow } from '../dashboard.js';
import { onsetLine } from '../onset.js';
import { windowEnd } from '../settings.js';
import { NO_STORE } from '../edition.js';
import { CreateDemo } from './create-demo.jsx';
import { FirstLook } from './evidence.jsx';
import { NextStep } from './next-step.jsx';
import { RecordLine } from './record.jsx';
import { SeenBefore } from './seen-before.jsx';
import { VerdictTabs } from './verdict.jsx';
import { progressLine } from './verdict-words.js';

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

/** Where the run is, as the tracker's stages: done ones visited, this one current.
    @returns {{ id: string, label: string, percentageComplete: number, status: 'visited' | 'current' | 'unvisited' }[]} */
function stages(run) {
  const list = ['upload', 'sample', 'monitoring'].includes(run.kind) ? UPLOAD_STEPS : DRILL_STEPS;
  const at = Math.max(0, list.findIndex(([phase]) => phase === run.phase));
  return list.map(([id, label], i) => ({
    id, label, percentageComplete: i < at ? 100 : 0, status: i < at ? 'visited' : i === at ? 'current' : 'unvisited',
  }));
}
/** Why a run started with nobody pressing a button: a new incident read from monitoring, or an attached file. */
const automatic = (run, verb) => (run.kind === 'monitoring'
  ? `${verb} by itself when the incident was created, from ${run.demo ? "Sherlog's demo store" : 'your monitoring'}.${run.onset ? ` ${onsetLine(run.onset)}` : ''}`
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
        <Text>{run.retry
          ? `Atlassian's Claude is busy, so Sherlog tries again in about ${Math.ceil(run.retry.wait / 60)} min (attempt ${run.retry.attempt} of ${run.retry.of}).`
          : SAYS[run.phase] || 'Working…'}</Text>
      </Inline>
      {progressLine(run) && <Text size="small">{progressLine(run)}</Text>}
      <FirstLook firstLook={run.firstLook} />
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
    const r = /** @type {{ refused?: string }} */ (await invoke('feedback', { right, cause, shown: run.requestId }));
    if (r?.refused) setNote(r.refused);
    else if (isRun(r)) onChange(r);
  };
  const named = [...(run.verdict?.causes || []).map((c) => c.service), ...(run.verdict?.blast?.abnormal || []),
    ...(run.verdict?.nothing ? (run.firstLook?.suspects || []).map((s) => s.service) : [])];
  const options = [...new Set(named)].map(option).concat([{ label: 'Something else', value: 'something else' }]);
  return (
    <Stack space="space.100">
      <Heading as="h4">Was Sherlog right?</Heading>
      {note && <Text>{note}</Text>}
      {!wrong ? (
        <Inline space="space.100">
          <Button onClick={() => send(true)}>{run.verdict?.nothing ? 'Yes, nothing was broken' : 'Yes, that was the cause'}</Button>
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

/** A finished run, verdict first: one line with the cause, how sure and the loop's one next step as its button; then
    what that step does and the checks the verdict passed, with how sure and from what one click away; then the rest
    in tabs. */
function Result({ run, onChange }) {
  if (run.phase === 'failed') {
    return <SectionMessage appearance="error" title="The run did not finish"><Text>{run.error}</Text></SectionMessage>;
  }
  return (
    <Stack space="space.200">
      <NextStep run={run} onChange={onChange} automatic={run.by === 'automation' ? automatic(run, 'Investigated') : null} />
      <SeenBefore run={run} />
      {/* nothing stood out: no reason, nothing ruled out, no calls and no drafts to show */}
      {!run.verdict?.nothing && <VerdictTabs run={run} />}
      <Feedback run={run} onChange={onChange} />
      {(run.commented || run.commentError) && (
        <Text size="small">{run.commented ? 'Also added to this issue as an internal comment.' : run.commentError}</Text>
      )}
      {/* read again after each step the panel takes that adds an entry */}
      <RecordLine key={`${run.requestId}-${run.rollbackKey}-${run.fixCheck?.at}-${run.pirUrl}`} />
    </Stack>
  );
}

/** The issue's own investigation first: from the team's monitoring, or a telemetry file attached to it. */
function InvestigateThis({ files, source, practice, onStart }) {
  const [started, setStarted] = useState(STARTED[0]);
  return (
    <Stack space="space.100">
      <Heading as="h4">Investigate this incident</Heading>
      {practice ? (
        // a practice incident's outage is the demo store's: a run that failed or never started is one click from another
        <Stack space="space.050">
          <Text>This is a practice incident. Sherlog reads 10 minutes of its demo shop's monitoring, where an outage is in progress, and investigates them: about a minute.</Text>
          <Button appearance="primary" onClick={() => onStart({ kind: 'monitoring', demoStore: true })}>Investigate the demo outage again</Button>
        </Stack>
      ) : source === null ? null : source.connected ? (
        <Stack space="space.050">
          <Text>
            Sherlog reads 10 minutes of {source.demo ? "Sherlog's demo store (a simulated shop with an outage each hour)" : 'your monitoring'}, from 5 minutes before the incident started, and investigates them.
            {source.auto ? ' New incidents are investigated this way as they are created.' : ''}
          </Text>
          <Label labelFor="sherlog-started">When did it start?</Label>
          <Select inputId="sherlog-started" options={STARTED} value={started} onChange={(o) => setStarted(o || STARTED[0])} />
          <Button appearance="primary" onClick={() => onStart({ kind: 'monitoring', end: windowEnd(started.value) })}>Investigate from monitoring</Button>
        </Stack>
      ) : source.noEgress ? (
        <Text>{NO_STORE} A Jira admin can turn on Sherlog's demo store in Jira settings, Apps, Sherlog settings.</Text>
      ) : (
        <Text>Connect your monitoring and every new incident is investigated as it is created: a Jira admin adds your Prometheus-compatible store or Datadog, or Sherlog's demo store, in Jira settings, Apps, Sherlog settings.</Text>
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
/** Sherlog's lab is asked what it can break only when someone opens the demos: opening a panel calls no one. */
function TrySherlog({ onStart }) {
  const [open, setOpen] = useState(false);
  const [meta, setMeta] = useState(null);
  const [unreachable, setUnreachable] = useState(false);
  const [service, setService] = useState(null);
  const [fault, setFault] = useState(null);
  const openDemos = () => {
    setOpen(true);
    invoke('meta').then(setMeta).catch(() => setUnreachable(true));
  };
  if (!open) {
    return <Button appearance="subtle" onClick={openDemos}>Try Sherlog on a demo</Button>;
  }
  return (
    <Stack space="space.150">
      <Heading as="h4">Try Sherlog on a demo</Heading>
      <Text>These run on Sherlog's own systems, not yours, and need no outage of your own. They report here; what this issue had before stays under Earlier runs. The sample outage takes about a minute.</Text>
      <Button onClick={() => onStart({ kind: 'sample' })}>Investigate a sample outage</Button>
      {/* the Forge-only edition has no lab: only the sample, which is bundled */}
      {!meta?.noEgress && (
        <>
          <Text weight="bold">Or break Sherlog's real eight-service system and watch it prove its answer by rolling it back (about two minutes)</Text>
          {unreachable && <Text>Sherlog's lab could not be reached. Try again in a minute; the sample outage above still works.</Text>}
          {meta && !meta.labOn && <Text>The real-system lab is switched off on the Sherlog server right now.</Text>}
          <Label labelFor="sherlog-service">Service to break</Label>
          <Select inputId="sherlog-service" options={(meta?.services || []).map(option)} onChange={(o) => setService(o?.value)} />
          <Label labelFor="sherlog-fault">Fault</Label>
          <Select inputId="sherlog-fault" options={(meta?.faults || []).map(option)} onChange={(o) => setFault(o?.value)} />
          <Inline space="space.100" shouldWrap>
            <Button isDisabled={!service || !fault || !meta?.labOn} onClick={() => onStart({ kind: 'drill', service, fault })}>Break it for real</Button>
            <Button isDisabled={!meta?.labOn} onClick={() => onStart({ kind: 'moriarty' })}>Summon Moriarty</Button>
          </Inline>
          <Text size="small">Moriarty: a second AI agent that breaks Sherlog's lab on purpose, to test whether Sherlog finds the cause.</Text>
        </>
      )}
    </Stack>
  );
}

/** On a real incident no demo runs, so its record stays the team's: only the way to a practice incident. */
function DemoElsewhere() {
  return (
    <Stack space="space.050">
      <Text size="small">New to Sherlog? Demos never run on a real incident. Create a demo incident and watch the whole loop on a practice one.</Text>
      <CreateDemo />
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
        return <Text key={`${r.updatedAt}-${r.kind}`}>{`${row.what}: ${row.verdict}${row.checked ? ` · ${row.proof}` : ''}${r.feedback ? ` · ${row.team}` : ''} · ${new Date(r.updatedAt).toLocaleString()}`}</Text>;
      })}
    </Stack>
  );
}

/** The name of More's button: what is behind it, at most two things, so it fits one line of a 320 px panel (Atlassian's
    Button cuts a longer name). Earlier runs are named before the demos. */
const againLabel = (demos, earlier) => `Investigate again${earlier ? `, earlier runs (${earlier})` : demos ? ', try a demo' : ''}`;

/** Behind one quiet button while a verdict is shown, so the verdict is not followed by a wall of controls. */
function More({ collapsed, label, children }) {
  const [opened, setOpened] = useState(false);
  if (collapsed && !opened) return <Button appearance="subtle" onClick={() => setOpened(true)}>{label}</Button>;
  return <>{children}</>;
}

function App() {
  const [run, setRun] = useState(undefined); // undefined while loading, null when this issue has no run
  const [files, setFiles] = useState([]);
  const [notice, setNotice] = useState(null);
  const [unread, setUnread] = useState(null); // why the last read failed, until one works
  const starting = useRef(false);
  const [source, setSource] = useState(null);
  const [history, setHistory] = useState([]);
  const [incident, setIncident] = useState(null); // a real incident: no demos here (null while asking)
  const [practice, setPractice] = useState(false); // a practice incident Sherlog filed: its outage is the demo store's
  const [readAt, setReadAt] = useState(0); // when the run was last read
  const refresh = () => invoke('get').then((r) => {
    setRun(isRun(r) ? r : null);
    setReadAt(Date.now());
    setUnread(null);
  }).catch((e) => {
    setUnread(e.message);
    setRun((was) => (was === undefined ? null : was));
  });
  const refreshHistory = () => invoke('history').then((h) => setHistory(Array.isArray(h) ? h : [])).catch(() => setHistory([]));

  useEffect(() => {
    refresh();
    refreshHistory();
    invoke('attachments').then(setFiles).catch(() => setFiles([]));
    invoke('source:status').then((r) => setSource(r || { connected: false })).catch(() => setSource({ connected: false }));
    // unknown counts as not an incident: the server refuses a demo on a real one anyway
    invoke('realIncident').then((/** @type {{ real: boolean, practice?: boolean }} */ r) => {
      setIncident(!!r?.real);
      setPractice(!!r?.practice);
    }).catch(() => setIncident(false));
  }, []);

  const unfinished = isRun(run) && !['done', 'failed'].includes(run.phase);
  const stalled = unfinished && readAt - (run.updatedAt || 0) > STALE_MS; // no progress for that long when last read
  // a verdict is saved before the deploy, the demo's truth and the comment are: read on until the run's last save
  const finishing = isRun(run) && run.phase === 'done' && !run.commented && !run.commentError
    && readAt - (run.updatedAt || 0) <= STALE_MS;
  const working = (unfinished && !stalled) || finishing;
  useEffect(() => {
    if (!working) return undefined;
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [working]);

  const onStart = async (request) => {
    if (starting.current) return; // a second click while the first start is on its way
    starting.current = true;
    setNotice(null);
    try {
      const state = /** @type {{ refused?: string }} */ (await invoke('start', request));
      if (state?.refused) setNotice(state.refused);
      if (isRun(state)) {
        setRun(state);
        refreshHistory();
      }
    } catch (e) {
      setNotice(e.message);
    } finally {
      starting.current = false;
    }
  };

  if (run === undefined) return <Spinner label="Reading Sherlog's verdict on this issue" />;
  return (
    <Stack space="space.200">
      {notice && <SectionMessage appearance="warning"><Text>{notice}</Text></SectionMessage>}
      {unread && <SectionMessage appearance="warning"><Text>{unread}</Text></SectionMessage>}
      {stalled && <SectionMessage appearance="warning"><Text>The last run stopped without finishing. Start it again below.</Text></SectionMessage>}
      {isRun(run) && !stalled && (working ? <Running run={run} /> : <Result run={run} onChange={setRun} />)}
      {!working && (
        <More collapsed={isRun(run) && run.phase === 'done' && !stalled}
          label={againLabel(incident === false, history.length)}>
          <InvestigateThis files={files} source={source} practice={practice} onStart={onStart} />
          {incident === false && <TrySherlog onStart={onStart} />}
          <EarlierRuns runs={history} />
          {incident && <DemoElsewhere />}
        </More>
      )}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
