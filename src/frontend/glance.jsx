import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Lozenge, Spinner, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';
import { needsFixCheck } from '../gate.js';
import { OUTSIDE_GLANCE, glanceLine, outsideRecord } from './verdict-words.js';

/** The resolve gate's one short line, when Sherlog added it to this incident's workflow (src/gate-setup.js gate:glance). */
const gateLine = (gate, run, signed) => `Resolve gate on in ${gate.project}: ${!needsFixCheck(run) ? 'nothing holds it open.'
  : !signed?.signoff ? 'held open until the fix check clears or someone signs off.'
    : signed.separate ? 'signed off without the fix check; someone else resolves it.' : 'signed off without the fix check, so nothing holds it open.'}`;

/** The issue's right-hand column: Sherlog's verdict at a glance, a lozenge and one short line, with the measured record
    and the resolve gate in a short line each when they apply; the panel below has the rest. */
function Glance() {
  const [run, setRun] = useState(undefined);
  const [gate, setGate] = useState(null);
  const [signed, setSigned] = useState(null); // the sign-off that counts for this run, if one was given
  useEffect(() => {
    invoke('get').then((r) => setRun(r ?? null)).catch(() => setRun(null));
    invoke('gate:glance').then((/** @type {{ on?: boolean, project?: string }} */ g) => {
      setGate(g);
      if (g?.on) invoke('signoff:get').then(setSigned).catch(() => setSigned(null));
    }).catch(() => setGate(null));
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
      <Text>{glanceLine(run)}</Text>
      {outsideRecord(run) && <Text>{OUTSIDE_GLANCE}</Text>}
      {gate?.on && <Text>{gateLine(gate, run, signed)}</Text>}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <Glance />
  </React.StrictMode>,
);
