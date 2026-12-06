import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Button, Inline, Label, SectionMessage, Select, Spinner, Stack, Text, useProductContext } from '@forge/react';
import { invoke, view } from '@forge/bridge';

// The edit view of the dashboard gadget (gadget.jsx): the project whose incidents it counts, or every project the
// person looking can see, saved with the gadget by Jira (view.submit).

const UNREACHED = 'Sherlog could not be reached. Try again in a minute.';
const ALL = { label: 'Every project you can see', value: '' };

/** The edit view: the project whose incidents the gadget counts, or every project; saved with the gadget. */
function Edit({ project }) {
  const [projects, setProjects] = useState(null);
  const [picked, setPicked] = useState(project ?? '');
  const [error, setError] = useState(null);
  useEffect(() => {
    invoke('gadget:projects').then((/** @type {{ projects?: { label: string, value: string }[], error?: string }} */ r) => (r?.projects
      ? setProjects([ALL, ...r.projects]) : setError(r?.error ?? UNREACHED))).catch(() => setError(UNREACHED));
  }, []);
  const save = () => view.submit({ project: picked || null }).catch(() => setError('The gadget could not be saved. Try again.'));
  if (!projects && !error) return <Spinner label="Loading your projects" />;
  return (
    <Stack space="space.100">
      {projects && (
        <>
          <Label labelFor="sherlog-gadget-project">Project</Label>
          <Select inputId="sherlog-gadget-project" options={projects} value={projects.find((o) => o.value === picked) ?? null}
            onChange={(o) => setPicked(o?.value ?? '')} />
          <Text size="small">The gadget counts the investigations of this project's incidents, or of every project you can see.</Text>
          <Inline><Button appearance="primary" onClick={save}>Save</Button></Inline>
        </>
      )}
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
    </Stack>
  );
}

function App() {
  const context = useProductContext();
  if (!context) return <Spinner label="Loading the gadget's settings" />;
  return <Edit project={context.extension?.gadgetConfiguration?.project || null} />;
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
