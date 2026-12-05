import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, EmptyState, Heading, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Text, xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { countLine, culpritLine, practiceLine, repeatCulprits, summarize, toRow, valueTiles } from '../dashboard.js';
import { CreateDemo } from './create-demo.jsx';
import { WideTable } from './wide-table.jsx';

// every tile one width, so a row of them reads as a row; the Inline stretches them to one height
const tile = xcss({
  borderColor: 'color.border', borderStyle: 'solid', borderWidth: 'border.width', borderRadius: 'radius.small',
  padding: 'space.200', width: '240px',
});

/** One figure and what it is out of, in words. */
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

/** The leader's view: four tiles (how often Sherlog was right here, how fast, how often a person took over, whether
    the fixes held), the services named more than once, then the practice runs and the count, each said in words. */
function Totals({ runs }) {
  const t = summarize(runs);
  const culprits = repeatCulprits(runs);
  const practice = practiceLine(t);
  return (
    <Stack space="space.200">
      <Inline space="space.200" alignBlock="stretch" shouldWrap>
        {valueTiles(runs).map((figure) => <Stat key={figure.label} {...figure} />)}
      </Inline>
      {culprits.length > 0 && (
        <Stack space="space.050">
          <Heading as="h3">Named more than once</Heading>
          {culprits.map((c) => <Text key={`${c.demo} ${c.service}`}>{culpritLine(c)}</Text>)}
        </Stack>
      )}
      {practice && <Text size="small">{practice}</Text>}
      <Text>{countLine(t)}</Text>
    </Stack>
  );
}

// Seven columns cannot reflow into 320 px, so the table keeps 1000 px and scrolls in its own box (wide-table.jsx). Each
// column's share is sized to its words; the verdict's to its widest lozenge, a hand-over with its first suspect.
const WIDTHS = { Issue: 12, 'What ran': 10, Verdict: 30, Proof: 14, Team: 10, Review: 9, When: 15 };
const HEAD = { cells: Object.entries(WIDTHS).map(([c, width]) => ({ key: c, content: c, width })) };
const LOZENGE_MAX = 320; // UI Kit's default of 200 px cuts "Handed to a person · first suspect cache"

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
      cell('verdict', <Lozenge appearance={!r.answered && run.phase === 'done' ? 'moved' : 'default'} maxWidth={LOZENGE_MAX}>{r.verdict}</Lozenge>),
      // a proof in a lozenge whose words say what it showed; no proof yet, in plain words that say why
      cell('proof', r.checked ? <Lozenge appearance={r.proved ? 'success' : r.partly ? 'moved' : 'removed'} maxWidth={LOZENGE_MAX}>{r.proof}</Lozenge> : r.proof),
      cell('team', r.team),
      cell('review', r.review ? <Link href={r.review} openNewTab>{r.reviewText}</Link> : r.reviewText),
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
      description="Create a demo incident below, or open any issue and use the Sherlog panel: investigate the sample outage, or run a drill on a real system." />;
  }
  return (
    <>
      <Totals runs={data.runs} />
      <WideTable minWidth="1000px" label="Sherlog investigations on this site" head={HEAD} rows={data.runs.map(rowOf)} rowsPerPage={20} />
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
        How Sherlog has done on this site, from the investigations you can see: how often it was right, how fast it
        reached a verdict, what it handed to a person and whether the fixes held. Then the investigations, newest first.
        A Claude agent investigates with read-only tools; plain code checks every citation.
      </Text>
      <Runs data={data} />
      <DemoLab />
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
