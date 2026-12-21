import React, { useEffect, useState } from 'react';
import { Inline, Link, Lozenge, Stack, Text } from '@forge/react';
import { invoke } from '@forge/bridge';
import { seenCause, seenFix, seenTitle } from '../report.js';

// the words carry the meaning, so colour is never the only signal
const fixLook = (held) => (held === true ? 'success' : held === false ? 'removed' : 'default');

/** Incident memory, under the verdict: earlier incidents on this site whose root cause was the same service (the same
    reading first), each a link, with whether its fix held and its review (src/seen-before.js). Nothing when none. */
export function SeenBefore({ run }) {
  const [seen, setSeen] = useState(null);
  useEffect(() => {
    invoke('seenBefore').then((/** @type {{ matches?: object[] } | null} */ r) => setSeen(r?.matches?.length ? r : null))
      .catch(() => setSeen(null));
  }, [run.requestId]);
  if (!seen) return null;
  return (
    <Stack space="space.050">
      <Text weight="bold">{seenTitle(seen)}</Text>
      {seen.matches.map((m) => (
        <Inline key={m.issueKey} space="space.100" alignBlock="center" shouldWrap>
          <Link href={`/browse/${m.issueKey}`}>{m.issueKey}</Link>
          <Text>{`${m.summary} · ${new Date(m.at).toLocaleString()} · ${seenCause(m)}`}</Text>
          <Lozenge appearance={fixLook(m.fixHeld)}>{seenFix(m.fixHeld)}</Lozenge>
          {m.pointedAt && <Text size="small">{`Its fix check said to look next at ${m.pointedAt}.`}</Text>}
          {m.review && <Link href={m.review} openNewTab>Its review</Link>}
        </Inline>
      ))}
      {seen.more > 0 && <Text size="small">{`And ${seen.more} more.`}</Text>}
    </Stack>
  );
}
