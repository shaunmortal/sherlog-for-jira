import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Lozenge, Spinner, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';
import { fixLine, headline } from '../report.js';

/** The issue's right-hand column: Sherlog's verdict at a glance; the panel below has the evidence and the drafts. */
function Glance() {
  const [run, setRun] = useState(undefined);
  useEffect(() => {
    invoke('get').then((r) => setRun(r ?? null)).catch(() => setRun(null));
  }, []);
  if (run === undefined) return <Spinner label="Reading Sherlog's verdict" />;
  if (!run?.phase) return <Text>Not investigated yet. Investigate it from the Sherlog panel.</Text>;
  if (run.phase === 'failed') return <Text>{`The last run failed: ${run.error || 'see the Sherlog panel'}`}</Text>;
  if (run.phase !== 'done') return <Text>Sherlog is investigating. The verdict appears here when it is done.</Text>;
  const v = run.verdict || {};
  return (
    <Stack space="space.100">
      {/* a root cause is a finding, not good news: neutral, never green; a hand-over waits on a person */}
      <Lozenge appearance={v.answer ? 'default' : 'moved'}>{v.answer ? `Root cause: ${v.answer}` : v.nothing ? 'Nothing stands out' : 'Handed to a person'}</Lozenge>
      <Text>{headline(run)}</Text>
      {run.fixCheck && <Text>{fixLine(run.fixCheck)}</Text>}
      <Text>{v.nothing ? 'The first look, and the way to have Claude investigate anyway, are in the Sherlog panel.'
        : 'The evidence, what was ruled out and the drafts are in the Sherlog panel.'}</Text>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <Glance />
  </React.StrictMode>,
);
