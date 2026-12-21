import React, { useEffect, useState } from 'react';
import {
  Box, Button, Code, Heading, Inline, Link, Lozenge, SectionMessage, Stack, Strong, Tab, TabList, TabPanel, Tabs, Text, xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { OUTSIDE_RECORD, sureRecord, sureWords } from '../calibration.js';
import { graphLine } from '../callgraph.js';
import { logsLine } from '../loki.js';
import { deployLine, graphDeployParts } from '../deploys.js';
import { title, whereLine } from '../report.js';
import { warning } from '../engine/shield.js';
import { ReadingChart } from './evidence.jsx';
import { SpreadMap } from './spread.jsx';
import { WideTable } from './wide-table.jsx';
import {
  ANYWAY_NOTE, QUIET_RECORD, UNPROVEN, UNPROVEN_RECORD, callsLine, checksOf, citedBy, decisionOf, duelWords, evidenceLine, firstLookVersus, outsideRecord, readOf,
  reasonWords, roleOf, rollbackWords, routeLine, sawOf, sentence, sureFor, symptomLine, truthWords, unproven,
} from './verdict-words.js';

// the words carry the meaning, so colour is never the only signal
const mark = (ok) => (ok === true ? '✓ ' : ok === false ? '✗ ' : '');
const look = (ok) => (ok === true ? 'success' : ok === false ? 'removed' : 'default');
const LOZENGE_MAX = 320; // UI Kit's default of 200 px cuts "✓ Explains all 3 abnormal services"
const tabBody = xcss({ paddingBlockStart: 'space.150' });

/** "Very likely: when Sherlog was this sure, it was right 165 times in 167 (on 252 benchmark outages)." */
const howSure = (confidence, kind) => `${sentence(sureWords(confidence))}: ${sureRecord(confidence, kind)}.`;
const sureLook = (words) => (words === 'very likely' ? 'success' : words === 'likely' ? 'inprogress' : 'moved');

/** The verdict in one line, above everything else: the cause and when it was deployed, how sure in words, and
    `children`, the loop's one next step as its primary button when it needs no field filled first (src/frontend/
    next-step.jsx puts it here). A hand-over says why, and which suspect to look at first. A verdict outside what "how
    sure" was measured on says so under the lozenge. A root cause's evidence follows in one line (evidenceLine); its
    reading is drawn in the Why tab only, as UI Kit's chart always brings axes, a legend and a title of its own. */
export function DecisionLine({ run, children = null }) {
  const d = decisionOf(run);
  return (
    <Stack space="space.050">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Heading as="h3">{d.cause}</Heading>
        {d.sure && <Lozenge appearance={sureLook(d.words)} maxWidth={LOZENGE_MAX}>{d.sure}</Lozenge>}
        {children}
      </Inline>
      {outsideRecord(run) && <SectionMessage appearance="warning"><Text>{OUTSIDE_RECORD}</Text></SectionMessage>}
      {run.verdict?.tampering && <SectionMessage appearance="warning" title="Possible tampering"><Text>{warning(run.verdict.tampering)}</Text></SectionMessage>}
      {d.why && <Text>{d.why}</Text>}
      {evidenceLine(run) && <Text>{evidenceLine(run)}</Text>}
      <SpreadMap run={run} />
    </Stack>
  );
}

/** The production deploy and pull request Teamwork Graph links to the root cause, asked as the person looking and
    never stored (src/teamwork-graph.js): only for a root cause from the team's own monitoring, and null until it
    answers, or when it shows none (a site without that data). */
function useGraphDeploy(run) {
  const [found, setFound] = useState(null);
  const asks = run.kind === 'monitoring' && !run.demo && !!run.verdict?.answer;
  useEffect(() => {
    if (!asks) return;
    invoke('graphDeploy').then((/** @type {{ at?: number } | null} */ r) => setFound(r?.at ? r : null)).catch(() => setFound(null));
  }, [asks, run.requestId]);
  return asks ? found : null;
}

/** Under the next step: the checks the verdict passed, then the deploy Teamwork Graph shows with its pull request, and
    the change the store shows (src/deploys.js), or that there was none. */
export function VerdictChecks({ run }) {
  const graph = useGraphDeploy(run);
  return (
    <Stack space="space.100">
      <Inline space="space.075" shouldWrap>
        {checksOf(run).map((c) => (
          <Lozenge key={c.label} appearance={look(c.ok)} maxWidth={LOZENGE_MAX}>{mark(c.ok) + c.label}</Lozenge>
        ))}
      </Inline>
      {graph && (
        <Text>{graphDeployParts(graph).map((p, i) => (p.href ? <Link key={i} href={p.href} openNewTab>{p.text}</Link> : p.text))}</Text>
      )}
      {deployLine(run) && <Text>{deployLine(run)}</Text>}
    </Stack>
  );
}

/** A quiet button that shows what it holds right under it, and hides it again. UI Kit has no expand component and its
    Button takes no aria-expanded, so the button's own name says the state ("Show …" / "Hide …"); it keeps its place
    and its focus. No icon: a glyph's name ("chevron-down") was read out as part of the button's name. */
function Disclosure({ label, children }) {
  const [open, setOpen] = useState(false);
  return (
    <Stack space="space.100">
      <Inline>
        <Button appearance="subtle" spacing="compact" onClick={() => setOpen(!open)}>
          {`${open ? 'Hide' : 'Show'} ${label}`}
        </Button>
      </Inline>
      {open && children}
    </Stack>
  );
}

/** How sure, and from what: what "how sure" has meant on real outages, or that this run is outside it, then what ran
    and why it started. Closed at first, so the verdict and its next step lead. */
export function HowSure({ run, automatic = null }) {
  const top = run.verdict?.causes?.[0];
  return (
    <Disclosure label="how sure, and from what">
      {top && <Text>{sureFor(run, top.confidence) === UNPROVEN ? UNPROVEN_RECORD : outsideRecord(run) ? OUTSIDE_RECORD : howSure(top.confidence, run.kind)}</Text>}
      {run.verdict?.nothing && <Text>{QUIET_RECORD}</Text>}
      {run.anyway && <Text>{ANYWAY_NOTE}</Text>}
      <Text size="small">{automatic ? `${title(run)}. ${automatic}` : `${title(run)}.`}</Text>
    </Disclosure>
  );
}

/** What the outage looked like where the run keeps it, then why this answer, what proved it, and what was really broken
    where that is known. */
function Why({ run }) {
  const v = run.verdict || {};
  const top = v.causes?.[0];
  const lines = [
    ['Proof by rollback', rollbackWords(run.rollback)],
    ['What was really broken', truthWords(run.truth)],
    ['Sherlog vs Moriarty', duelWords(run.duel)],
    ['The first look', firstLookVersus(run)],
    ['How it was checked', routeLine(run)],
    ['Call graph', graphLine(run.graph)],
    ['Logs', logsLine(run.logs)],
  ].filter(([, line]) => line);
  return (
    <Stack space="space.100">
      {symptomLine(run) && <Text><Strong>The outage: </Strong>{symptomLine(run)}</Text>}
      {top?.reason
        ? <Text><Strong>{v.answer ? `Why ${v.answer}: ` : unproven(run) ? `What Claude claimed of ${top.service}, not proven: ` : `Why ${top.service} was the first suspect: `}</Strong>{top.reason}</Text>
        : <Text>Sherlog gave no reason for this run.</Text>}
      <ReadingChart run={run} />
      {lines.map(([label, line]) => <Text key={label}><Strong>{`${label}: `}</Strong>{line}</Text>)}
      <Text size="small">{whereLine(run)}</Text>
    </Stack>
  );
}

// each table keeps a width its words fit, and scrolls in its own box in a narrower panel (wide-table.jsx): the status
// column fits "Abnormal, not explained by <service>", the citations "✗ <service>, failed the check"
const RULED_OUT_HEAD = { cells: [
  { key: 'service', content: 'Service', width: 18 },
  { key: 'status', content: 'Status', width: 40 },
  { key: 'why', content: 'Why it is not the cause', width: 42 },
] };

/** Why not each other suspect, one row each. */
function RuledOut({ run }) {
  const v = run.verdict || {};
  const rows = Object.entries(v.why_not || {}).map(([service, why]) => {
    const role = roleOf(v, service);
    return { key: service, cells: [
      { key: 'service', content: <Code>{service}</Code> },
      { key: 'status', content: <Lozenge appearance={role.appearance} maxWidth={LOZENGE_MAX}>{role.label}</Lozenge> },
      { key: 'why', content: reasonWords(why) },
    ] };
  });
  const none = v.answer ? 'No other service was a suspect.' : 'Sherlog handed this to a person, so it ruled nothing out.';
  return <WideTable minWidth="580px" label="Why each other suspect is not the cause" head={RULED_OUT_HEAD} rows={rows} emptyView={<Text>{none}</Text>} />;
}

const EVIDENCE_HEAD = { cells: [
  { key: 'id', content: 'Call', width: 8 },
  { key: 'read', content: 'What Sherlog read', width: 27 },
  { key: 'saw', content: 'What it showed', width: 35 },
  { key: 'cited', content: 'Cited for', width: 30 },
] };

/** The read-only calls, summed up in one line, then each in plain words, with the call id that citations name and who
    cited it. */
function Evidence({ run }) {
  const trail = run.trail || [];
  const causes = (run.verdict?.causes || []).slice(0, 3);
  const cited = citedBy(causes);
  const rows = trail.map((c) => ({ key: c.id, cells: [
    { key: 'id', content: <Code>{c.id}</Code> },
    { key: 'read', content: readOf(c.call) },
    { key: 'saw', content: sawOf(c.saw) },
    { key: 'cited', content: (
      <Inline space="space.050" shouldWrap>
        {(cited.get(c.id) || []).map((s) => (
          <Lozenge key={s.service} appearance={look(s.verified)} maxWidth={LOZENGE_MAX}>
            {s.verified ? `✓ ${s.service}` : `✗ ${s.service}, failed the check`}
          </Lozenge>
        ))}
      </Inline>
    ) },
  ] }));
  return (
    <Stack space="space.100">
      {callsLine(run) && <Text>{callsLine(run)}</Text>}
      <WideTable minWidth="600px" label="The read-only calls Sherlog made, and which suspect cited each" head={EVIDENCE_HEAD} rows={rows}
        emptyView={<Text>No calls were kept for this run.</Text>} />
      {causes.length > 0 && <Text weight="bold">What plain code checked</Text>}
      {causes.map((c) => (
        <Text key={c.service}>
          {`${c.verified ? '✓' : '✗'} ${c.service} cites ${(c.evidence || []).join(', ') || 'no call'}: ${c.verify_note || (c.verified ? 'verified' : 'rejected')}`}
        </Text>
      ))}
    </Stack>
  );
}

/** The ticket note and the customer update: drafts a person reviews; Sherlog sends nothing. */
function Drafts({ run }) {
  const v = run.verdict || {};
  if (!v.ticket_note && !v.customer_update) return <Text>Sherlog wrote no drafts for this run.</Text>;
  return (
    <Stack space="space.150">
      <SectionMessage appearance="information" title="Drafts only">
        <Text>Sherlog sends nothing. A person reviews these, then sends or edits them.</Text>
      </SectionMessage>
      {v.ticket_note && (
        <Stack space="space.050">
          <Inline space="space.100" alignBlock="center"><Heading as="h4">Ticket note</Heading><Lozenge>Draft</Lozenge></Inline>
          <Text>{v.ticket_note}</Text>
        </Stack>
      )}
      {v.customer_update && (
        <Stack space="space.050">
          <Inline space="space.100" alignBlock="center"><Heading as="h4">Customer update</Heading><Lozenge>Draft for a person to send</Lozenge></Inline>
          <Text>{v.customer_update}</Text>
          {v.update_flags?.length > 0 && (
            <SectionMessage appearance="warning" title="Check before sending">
              <Text>{v.update_flags.join('; ')}</Text>
            </SectionMessage>
          )}
        </Stack>
      )}
    </Stack>
  );
}

/** The rest of the verdict, one tab each: why, what was ruled out, the evidence, the drafts. Their names are one word
    or two, with no counts: Atlassian's tabs cut a name that does not fit, and four longer ones do not fit a 320 px
    panel. */
export function VerdictTabs({ run }) {
  return (
    <Tabs id="sherlog-verdict-tabs">
      <TabList>
        <Tab>Why</Tab>
        <Tab>Ruled out</Tab>
        <Tab>Evidence</Tab>
        <Tab>Drafts</Tab>
      </TabList>
      <TabPanel><Box xcss={tabBody}><Why run={run} /></Box></TabPanel>
      <TabPanel><Box xcss={tabBody}><RuledOut run={run} /></Box></TabPanel>
      <TabPanel><Box xcss={tabBody}><Evidence run={run} /></Box></TabPanel>
      <TabPanel><Box xcss={tabBody}><Drafts run={run} /></Box></TabPanel>
    </Tabs>
  );
}
