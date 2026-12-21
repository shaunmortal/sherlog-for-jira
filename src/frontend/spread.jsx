import React from 'react';
import { Box, Inline, Stack, Strong, Text, xcss } from '@forge/react';
import { spreadOf } from './verdict-words.js';

// colour repeats what each box says in words, so it is never the only signal; one set of tokens per state, so
// light and dark both hold their contrast
const LOOK = Object.fromEntries(['danger', 'warning', 'success'].map((state) => [state, xcss({
  backgroundColor: /** @type {'color.background.danger'} */ (`color.background.${state}`),
  borderColor: /** @type {'color.border.danger'} */ (`color.border.${state}`),
  borderStyle: 'solid', borderWidth: 'border.width', borderRadius: 'radius.small', paddingBlock: 'space.100', paddingInline: 'space.150',
})]));

/** One service: its name, and its part in the outage. */
function Service({ service, says, state }) {
  return (
    <Box xcss={LOOK[state]}>
      <Stack>
        <Text><Strong>{service}</Strong></Text>
        <Text size="small">{says}</Text>
      </Stack>
    </Box>
  );
}

/** How the outage spread: what broke, then what it slowed, one column per call further away. The arrows follow the
    outage, from the service that broke to the ones that depend on it. */
export function SpreadMap({ run }) {
  const map = spreadOf(run);
  if (!map) return null;
  return (
    <Stack space="space.100">
      <Text weight="medium">{map.title}</Text>
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Service {...map.cause} state={map.fixed ? 'success' : 'danger'} />
        {map.tiers.map((tier) => (
          <Inline key={tier[0].service} space="space.100" alignBlock="center">
            <Text>→</Text>
            <Stack space="space.075">
              {tier.map((s) => <Service key={s.service} {...s} state={map.fixed ? 'success' : 'warning'} />)}
            </Stack>
          </Inline>
        ))}
      </Inline>
      {map.others && <Text size="small">{map.others}</Text>}
    </Stack>
  );
}
