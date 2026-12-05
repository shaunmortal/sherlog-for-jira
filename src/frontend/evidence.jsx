import React from 'react';
import { LineChart, SectionMessage, Stack, Text } from '@forge/react';
import { chartRows, firstLookBy, firstLookLines, readingSentence, readingTitle } from './verdict-words.js';

const CHART_HEIGHT = 260; // UI Kit's default of 400 px pushes the rest of the Why tab off an issue panel

/** While Claude works: the no-AI ranking, at once, labelled as what it is. The verified verdict replaces it. `final`:
    no verdict will, because nothing stood out and Claude was not asked. */
export function FirstLook({ firstLook, final = false }) {
  const lines = firstLookLines(firstLook);
  if (!lines.length) return null;
  return (
    <SectionMessage appearance="information" title={final ? 'First look, by plain rules (no AI)' : 'First look, by plain rules: no AI yet'}>
      <Stack space="space.050">
        {lines.map((line) => <Text key={line}>{line}</Text>)}
        <Text size="small">{final ? firstLookBy(firstLook)
          : `${firstLookBy(firstLook)} Claude's verified verdict replaces this: the first suspect here is sometimes only a victim of the real cause.`}</Text>
      </Stack>
    </SectionMessage>
  );
}

/** The root cause's worst reading, drawn: the incident's 10 minutes, and after a fix check on the team's own store
    the 10 minutes read then. The sentence under it says the same in words, as the chart's text alternative. */
export function ReadingChart({ run }) {
  const words = readingSentence(run.reading, run.fixCheck);
  if (!words) return null;
  return (
    <Stack space="space.050">
      <LineChart data={chartRows(run.reading)} xAccessor="minute" yAccessor="value" colorAccessor="when" height={CHART_HEIGHT}
        title={readingTitle(run.reading)} subtitle="Minutes into the 10 minutes Sherlog read; each point is the mean of 25 seconds." />
      <Text>{words}</Text>
    </Stack>
  );
}
