import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, DynamicTable, EmptyState, Heading, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Text, xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { summarize, toRow } from '../dashboard.js';
import { CreateDemo } from './create-demo.jsx';

// every tile one width, so a row of them reads as a row; the Inline stretches them to one height
const tile = xcss({
  borderColor: 'color.border', borderStyle: 'solid', borderWidth: 'border.width', borderRadius: 'radius.small',
  padding: 'space.200', width: '240px',
});

/** One number and what it is out of. */
function Stat({ value, label, detail }) {
  return (
    <Box xcss={tile}>
      <Stack space="space.050">
        <Heading as="h2">{value}</Heading>
        <Text weight="bold">{label}</Text>
        <Text size="small">{detail}</Text>
      </Stack>
    </Box>
  );
}

/** "2 of 3", or no tile at all while there is nothing to count: "0 of 0" says nothing. */
const Share = ({ part, of, label, detail }) => (of ? <Stat value={`${part} of ${of}`} label={label} detail={detail} /> : null);

function Totals({ runs }) {
  const t = summarize(runs);
  return (
    <Inline space="space.200" alignBlock="stretch" shouldWrap>
      <Stat value={t.finished} label="Investigations" detail={t.running ? `${t.running} running now` : 'finished'} />
      <Share part={t.answered} of={t.finished} label="Answered by Sherlog"
        detail={`${t.handedOver} handed to a person (under 80% sure, or unverified)${t.nothingStoodOut ? `; nothing stood out in ${t.nothingStoodOut}` : ''}`} />
      <Share part={t.truthRight} of={t.truthKnown} label="Right where the truth is known" detail="first suspect = what was really broken (lab, demo)" />
      <Share part={t.proved} of={t.rolledBack} label="Proved by a real rollback" detail="the outage stopped" />
      <Share part={t.fixVerified} of={t.fixChecked} label="Fixes verified"
        detail={`after the team's rollback${t.fixPartly ? `; symptoms stopped in ${t.fixPartly}, not verified` : ''}`} />
      <Share part={t.confirmed} of={t.reviewed} label="Confirmed by the team" detail="of the verdicts the team reviewed" />
      {t.duel && <Stat value={`${t.duel.sherlog} : ${t.duel.moriarty}`} label="Sherlog vs Moriarty" detail="duels on the real system" />}
    </Inline>
  );
}

const HEAD = { cells: ['Issue', 'What ran', 'Verdict', 'Proof', 'Team', 'Review', 'When'].map((c) => ({ key: c, content: c })) };

function rowOf(run) {
  const r = toRow(run);
  const cell = (key, content) => ({ key, content });
  return {
    key: r.issueKey,
    cells: [
      cell('issue', <Stack space="space.0"><Link href={`/browse/${r.issueKey}`}>{r.issueKey}</Link><Text size="small">{run.summary}</Text></Stack>),
      cell('what', r.what),
      // the root cause is a finding, not good news, so neutral; a hand-over waits on a person; only the proof is green,
      // and symptoms that stopped wait on a person too
      cell('verdict', <Lozenge appearance={!r.answered && run.phase === 'done' ? 'moved' : 'default'}>{r.verdict}</Lozenge>),
      cell('proof', r.proof === 'n/a' ? 'n/a' : <Lozenge appearance={r.proved ? 'success' : r.partly ? 'moved' : 'removed'}>{r.proof}</Lozenge>),
      cell('team', r.team),
      cell('review', r.review ? <Link href={r.review} openNewTab>Open</Link> : 'n/a'),
      cell('when', r.when ? new Date(r.when).toLocaleString() : ''),
    ],
  };
}

/** The whole loop on a practice incident: no store connected, no admin, nothing of the team's touched. */
function DemoLab() {
  return (
    <Stack space="space.100">
      <Heading as="h3">See the whole loop on a demo incident</Heading>
      <Text>
        Sherlog files a practice incident in the project you pick, reads 10 minutes of its demo shop's monitoring by
        itself, and posts the verdict there in about a minute. Then request the rollback, verify the fix and write the
        review. Nothing touches your systems, and no admin setup is needed.
      </Text>
      <CreateDemo pickProject />
    </Stack>
  );
}

function Runs({ data }) {
  if (!data) return <Spinner label="Loading Sherlog's investigations" />;
  if (data.error) return <SectionMessage appearance="error"><Text>{data.error}</Text></SectionMessage>;
  if (!data.runs.length) {
    return <EmptyState header="No investigations yet"
      description="Create a demo incident above, or open any issue and use the Sherlog panel: investigate the sample outage, or run a drill on a real system." />;
  }
  return (
    <>
      <Totals runs={data.runs} />
      <DynamicTable label="Sherlog investigations on this site" head={HEAD} rows={data.runs.map(rowOf)} rowsPerPage={20} />
    </>
  );
}

function App() {
  const [data, setData] = useState(null);
  useEffect(() => {
    invoke('dashboard').then(setData).catch(() => setData({ error: 'Sherlog could not be reached. Try again in a minute.' }));
  }, []);
  return (
    <Stack space="space.300">
      <Text>
        Every investigation on this site that you can see: what ran, Sherlog's verdict, whether a real rollback proved
        it, and what your team said. A Claude agent investigates with read-only tools; plain code checks every citation.
      </Text>
      <DemoLab />
      <Runs data={data} />
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
