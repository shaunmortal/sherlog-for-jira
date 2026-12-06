import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Inline, Link, SectionMessage, Spinner, Stack, Text, useProductContext, xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';

// "Sherlog: how incidents are going", a Jira dashboard gadget (jira:dashboardGadget): the leader's four figures from
// Apps → Sherlog in a few words each, and the open incidents waiting on a fix check, for the project picked in its
// edit view (gadget-edit.jsx), or every project.

const UNREACHED = 'Sherlog could not be reached. Try again in a minute.';

// two rows of two, each tile half its row, whatever the gadget's width (a fixed width wrapped them three and one in a
// half-width column)
const tile = xcss({
  borderColor: 'color.border', borderStyle: 'solid', borderWidth: 'border.width', borderRadius: 'radius.small',
  padding: 'space.100', width: '100%',
});
const rowsOfTwo = (items) => items.flatMap((item, i) => (i % 2 ? [] : [items.slice(i, i + 2)]));

/** A figure, what it is, and what it is out of in a few words. */
function Figure({ value, label, brief }) {
  return (
    <Box xcss={tile}>
      <Stack space="space.025">
        <Text weight="bold">{value}</Text>
        <Text size="small">{label}</Text>
        <Text size="small">{brief}</Text>
      </Stack>
    </Box>
  );
}

/** "Waiting on a fix check: INC-12, INC-15", each key a link, or that none is. */
function Waiting({ keys, more }) {
  if (!keys.length) return <Text>No open incident is waiting on a fix check.</Text>;
  return (
    <Text>
      {'Waiting on a fix check: '}
      {keys.map((key, i) => (
        <React.Fragment key={key}>{i ? ', ' : ''}<Link href={`/browse/${key}`}>{key}</Link></React.Fragment>
      ))}
      {more ? `, and ${more} more.` : '.'}
    </Text>
  );
}

function Figures({ project }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    invoke('gadget', { project }).then(setData).catch(() => setData({ error: UNREACHED }));
  }, [project]);
  if (!data) return <Spinner label="Loading Sherlog's figures" />;
  if (data.error) return <SectionMessage appearance="error"><Text>{data.error}</Text></SectionMessage>;
  const where = project ? `in ${project}` : 'in every project you can see';
  if (!data.finished) return <Text>{`No investigation has finished ${where} yet. Sherlog's figures show here once one has.`}</Text>;
  return (
    <Stack space="space.150">
      <Stack space="space.100">
        {rowsOfTwo(data.tiles).map((row) => (
          <Inline key={row[0].label} space="space.100" alignBlock="stretch">
            {row.map((figure) => <Figure key={figure.label} {...figure} />)}
          </Inline>
        ))}
      </Stack>
      <Waiting keys={data.waiting} more={data.more} />
      <Text size="small">{`From ${data.finished} finished ${data.finished === 1 ? 'investigation' : 'investigations'} ${where}. Every run is in Apps → Sherlog.`}</Text>
    </Stack>
  );
}

function App() {
  const context = useProductContext();
  if (!context) return <Spinner label="Loading Sherlog" />;
  return <Figures project={context.extension?.gadgetConfiguration?.project || null} />;
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
