import React, { useEffect, useState } from 'react';
import { Button, Label, Link, SectionMessage, Select, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';

const FAILED = 'The demo incident could not be created. Try again in a minute.';

/** "Create a demo incident": Sherlog files a practice incident as the person, then investigates it by itself from its
    demo store. With `pickProject` the person picks where, when there is a choice; without, it goes in this work item's
    project. */
export function CreateDemo({ pickProject = false }) {
  const [projects, setProjects] = useState(null);
  const [project, setProject] = useState(null);
  const [made, setMade] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!pickProject) return;
    invoke('demo:projects').then((/** @type {{ projects?: { label: string, value: string }[], error?: string }} */ r) => {
      if (!r?.projects) return setError(r?.error);
      setProjects(r.projects);
      if (r.projects.length === 1) setProject(r.projects[0].value);
    })
      .catch(() => setError('Your projects could not be read. Try again in a minute.'));
  }, [pickProject]);
  const create = async () => {
    setBusy(true);
    setError(null);
    const r = await invoke('demo:create', pickProject ? { project } : {}).catch(() => null);
    setBusy(false);
    if (r?.key) setMade(r);
    else setError(r?.error || FAILED);
  };
  if (made) {
    return (
      <SectionMessage appearance={made.refused ? 'warning' : 'success'} title={`Created ${made.key}`}>
        <Text>
          {made.refused || 'Sherlog is investigating it from its demo store; the verdict is there in about a minute.'}{' '}
          <Link href={`/browse/${made.key}`}>Open {made.key}</Link>
        </Text>
      </SectionMessage>
    );
  }
  return (
    <Stack space="space.100">
      {projects && !projects.length && <Text>You can't create work items in any project, so there is nowhere to file it.</Text>}
      {projects?.length > 0 && (
        <>
          <Label labelFor="sherlog-demo-project">Project</Label>
          <Select inputId="sherlog-demo-project" options={projects} value={projects.find((p) => p.value === project) ?? null} onChange={(o) => setProject(o?.value)} />
        </>
      )}
      <Button isDisabled={busy || (pickProject && !project)} onClick={create}>{busy ? 'Creating…' : 'Create a demo incident'}</Button>
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
    </Stack>
  );
}
