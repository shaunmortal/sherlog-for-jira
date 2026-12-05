import React, { useEffect, useState } from 'react';
import { Button, Inline, Label, SectionMessage, Select, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';

/** What src/gate-setup.js answers: gate:add and gate:remove say what they did, or a refusal or an error in words.
    @typedef {{ id: string, name: string, transitions: { id: string, name: string }[] }} GatedWorkflow
    @typedef {{ projectKey: string, workflows: GatedWorkflow[] }} Gate
    @typedef {{ workflow: string, transitions: string[] }} Row
    @typedef {{ refused?: string, error?: string, done?: 'added' | 'already' | 'removed' | 'gone', project?: string,
      changed?: Row[], kept?: Row[], leftAlone?: Row[], gate?: Gate | null, taskId?: string }} GateAnswer */

export const BY_HAND = 'By hand instead, in Jira: edit the workflow your incidents use, select each transition that '
  + 'resolves them, add a validator, pick Sherlog fix check, and publish the workflow.';
const listed = (rows) => rows.map((r) => `"${r.workflow}": ${r.transitions.join(', ')}`).join('; ');

/** "Resolve gate: on for INC, fails open", with what Sherlog added; or off. @param {Gate | null} gate */
export function gateState(gate, failsClosed) {
  if (!gate) return 'Resolve gate: off.';
  const where = gate.workflows.map((w) => `"${w.name}" (${w.transitions.map((t) => t.name).join(', ')})`).join(', ');
  return `Resolve gate: on for ${gate.projectKey}, fails ${failsClosed ? 'closed' : 'open'}. Sherlog added its fix check to ${where}.`;
}

/** The transitions into Done the gate left alone (src/gate-setup.js), in a sentence; '' when none. @param {Row[]} [rows] */
const leftWords = (rows) => (rows?.length
  ? ` Left alone, as they close without resolving (cancelled, declined, rejected, won't do or a duplicate): ${listed(rows)}.` : '');

/** What a click did, as a message. @param {GateAnswer | null} r */
function noteOf(r) {
  if (r?.refused) return { appearance: 'warning', title: 'Sherlog did not change the workflow', text: r.refused };
  if (!r?.done) return { appearance: 'error', title: 'The gate was not changed', text: r?.error || 'No answer from Sherlog. Try again.' };
  if (r.done === 'added') {
    return { appearance: 'success', title: `Resolve gate added for ${r.project}`, text: `Added Sherlog fix check to ${listed(r.changed)}.`
      + `${r.kept.length ? ` Already there: ${listed(r.kept)}.` : ''}${leftWords(r.leftAlone)} Nothing else in the workflow changed.`
      + `${r.taskId ? ` Jira is still applying it (task ${r.taskId}).` : ''}` };
  }
  if (r.done === 'already') {
    return { appearance: 'information', title: `The resolve gate is already on for ${r.project}`,
      text: `Sherlog fix check is already on ${listed(r.kept)}.${leftWords(r.leftAlone)} Nothing was changed.` };
  }
  if (r.done === 'removed') {
    return { appearance: 'success', title: `Resolve gate removed from ${r.project}`, text: `Removed Sherlog fix check from ${listed(r.changed)}. Nothing else in the workflow changed.` };
  }
  return { appearance: 'information', title: `Nothing to remove in ${r.project}`, text: "Sherlog's validator was already gone from the workflow, taken off by hand, so nothing was changed." };
}

/** "Add the resolve gate for me": the incident project (found from its incident work type when there is one), the
    button, Remove the gate once Sherlog added it, and the manual steps. `saved` is the gate settings:get read,
    `failsClosed` the saved mode. @param {{ saved: Gate | null, failsClosed: boolean }} props */
export function GateSetup({ saved, failsClosed }) {
  const [gate, setGate] = useState(saved);
  const [projects, setProjects] = useState(null); // null while Jira is asked
  const [project, setProject] = useState(saved?.projectKey ?? null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);

  useEffect(() => {
    invoke('gate:projects').then((/** @type {{ error?: string, projects?: { label: string, value: string }[] }} */ r) => {
      if (r?.error) setNote({ appearance: 'error', title: 'Your projects could not be read', text: r.error });
      setProjects(r?.projects ?? []);
      if (r?.projects?.length === 1) setProject((chosen) => chosen ?? r.projects[0].value);
    }).catch(() => setProjects([]));
  }, []);

  const act = async (key, payload) => {
    setBusy(true);
    const r = /** @type {GateAnswer | null} */ (await invoke(key, payload).catch(() => null));
    setBusy(false);
    if (r && 'gate' in r) setGate(r.gate);
    setNote(noteOf(r));
  };

  return (
    <Stack space="space.100">
      <Text>{gateState(gate, failsClosed)}</Text>
      <Text size="small">
        The resolve gate keeps an incident Sherlog answered from monitoring open until its fix check shows the outage
        stopped, or a person signs off with a reason in the Sherlog panel. Sherlog adds it to every transition that
        resolves an incident in the workflow your incident work type uses: into a Done status, but not one that cancels
        it, declines or rejects it, or closes it as won't do or a duplicate, so a false alarm can always be closed. It
        changes nothing else there. It works on
        company-managed projects whose workflow no other project uses, and on team-managed projects, whose workflow is
        their own; it refuses a shared or read-only workflow and says why.
      </Text>
      <Stack space="space.050">
        <Label labelFor="sherlog-gate-project">Incident project</Label>
        <Select inputId="sherlog-gate-project" options={projects ?? []} value={(projects ?? []).find((o) => o.value === project) ?? null}
          placeholder={projects ? 'Pick the project your incidents are filed in' : 'Reading your projects'}
          onChange={(o) => o && setProject(o.value)} />
        {projects?.length === 0 && (
          <Text size="small">No project has a work type Sherlog takes for incidents (one whose name says incident), so there is no workflow to gate.</Text>
        )}
      </Stack>
      <Inline space="space.100" shouldWrap>
        <Button isDisabled={busy || !project} onClick={() => act('gate:add', { project })}>Add the resolve gate for me</Button>
        {gate && <Button isDisabled={busy} onClick={() => act('gate:remove')}>Remove the gate</Button>}
      </Inline>
      {note && <SectionMessage appearance={note.appearance} title={note.title}><Text>{note.text}</Text></SectionMessage>}
      <Text size="small">{BY_HAND}</Text>
    </Stack>
  );
}
