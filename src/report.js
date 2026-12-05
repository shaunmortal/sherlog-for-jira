// A finished run as a Jira comment (Atlassian Document Format) and as plain text for Rovo. Drafts are marked as
// drafts; nothing here is sent to customers.

import { feedbackLine } from './feedback.js';
import { sureRecord, sureWords } from './calibration.js';
import { onsetLine } from './onset.js';
import { graphLine } from './callgraph.js';
import { deployLine } from './deploys.js';

/** @typedef {{ type: string, attrs?: object, content?: AdfNode[], text?: string, marks?: object[] }} AdfNode */

const pct = (x) => `${Math.round(100 * (x || 0))}%`;
const text = (t, marks) => ({ type: 'text', text: String(t), ...(marks ? { marks } : {}) });
const strong = (t) => text(t, [{ type: 'strong' }]);
const code = (t) => text(t, [{ type: 'code' }]);
const para = (...content) => ({ type: 'paragraph', content: content.filter((c) => c && c.text !== '') });
const bullets = (items) => ({ type: 'bulletList', content: items.map((c) => ({ type: 'listItem', content: [para(...c)] })) });
const panel = (panelType, ...content) => ({ type: 'panel', attrs: { panelType }, content });

export function title(state) {
  if (state.kind === 'moriarty') return 'Sherlog vs Moriarty: a drill on a real system';
  if (state.kind === 'drill') return `Sherlog drill: ${state.service} broken with ${state.fault} on a real system`;
  if (state.kind === 'monitoring') return state.demo ? "Sherlog investigation from the demo monitoring store" : 'Sherlog investigation from your monitoring';
  if (state.kind === 'sample') return 'Sherlog investigation of a sample outage: an online shop where checkout is slow';
  return 'Sherlog investigation of the attached telemetry';
}

function explains(blast) {
  const n = blast?.abnormal?.length;
  if (!n) return '';
  const k = blast.explained.length;
  if (k < n) return ` · explains ${k} of the ${n} abnormal services`;
  return n === 1 ? ' · explains the 1 abnormal service' : ` · explains all ${n} abnormal services`;
}

/** How sure, in words, then what that has meant on real outages, and the model's own number. */
const howSure = (top, kind) => `${sureWords(top?.confidence)}: ${sureRecord(top?.confidence, kind)} (the model said ${pct(top?.confidence)})`;

/** One line on what Sherlog concluded. */
export function headline(state) {
  const v = state.verdict;
  const top = v?.causes?.[0];
  if (!v) return 'No verdict.';
  if (v.answer) return `Root cause: ${v.answer} · ${sureWords(top?.confidence)} · citations checked by code${explains(v.blast)}`;
  const first = top ? ` First suspect: ${top.service} (${howSure(top, state.kind)}).` : '';
  return `Handed to a person: ${v.escalation || 'no verified answer'}.${first}`;
}

function rollbackLine(rb) {
  if (!rb) return null;
  return rb.proves
    ? `Rolled back ${rb.service} on the running system: the outage stopped.`
    : `Rolled back ${rb.service} on the running system: the outage kept going${rb.stillAlarming.length ? ` (${rb.stillAlarming.join(', ')})` : ''}.`;
}

/** What checking the fix found, and first whether the check ran by itself: `fix.auto` is the rollback request whose
    move to a done status started it, with nobody pressing "Verify the fix". */
export const fixLine = (fix) => (fix ? `${fix.auto ? `Checked by itself when ${fix.auto} was resolved. ` : ''}${fixFound(fix)}` : null);

/** After the team's rollback, did the outage stop? */
function fixFound(fix) {
  if (fix.method === 'replay') {
    return fix.cleared
      ? `Demo store: the outage Sherlog investigated, replayed with ${fix.service} rolled back, stopped. The fix is proven.`
      : `Demo store: the outage Sherlog investigated, replayed with ${fix.service} rolled back, went on${fix.stillAbnormal?.length ? ` (${fix.stillAbnormal.join(', ')})` : ''}. The fix did not work.`;
  }
  return fix.cleared
    ? `After the team rolled back ${fix.service}, every reading is back to its healthy baseline: the fix worked.`
    : `After the team rolled back ${fix.service}, still abnormal: ${(fix.stillAbnormal || []).join(', ') || 'the alarm'}. The fix did not clear it.`;
}

function truthLine(t) {
  if (!t) return null;
  return `What was really broken: ${t.root} (${t.fault})${t.decoy ? `, with a harmless decoy on ${t.decoy}` : ''}.`;
}

function duelLine(d) {
  if (!d) return null;
  const score = `Duels so far: Sherlog ${d.score?.sherlog ?? 0}, Moriarty ${d.score?.moriarty ?? 0}.`;
  if (d.sherlogWon) return `Sherlog beat Moriarty. ${score}`;
  if (d.handedOver && d.suspectRight) {
    return `Moriarty wins this one: Sherlog's first suspect was right, but under 80% sure it handed the call to a person. ${score}`;
  }
  return `Moriarty wins this one. ${score}`;
}

/** The comment body. */
// the team's own telemetry is investigated inside Atlassian; a drill runs in Sherlog's lab on its own systems
const IN_ATLASSIAN = new Set(['upload', 'sample', 'monitoring']);

/** Where the investigation ran and how its answer is held to account. */
export function whereLine(state) {
  return IN_ATLASSIAN.has(state.kind)
    ? 'Investigated inside Atlassian on Atlassian-hosted Claude, with read-only tools; plain code checks every citation.'
    : "Investigated in Sherlog's lab, on its own systems, with read-only tools; plain code checks every citation.";
}

export function toAdf(state) {
  const v = state.verdict || {};
  const top = v.causes?.[0];
  /** @type {AdfNode[]} */
  const content = [{ type: 'heading', attrs: { level: 3 }, content: [text(title(state))] }];
  if (v.answer) {
    content.push(panel('success', para(strong('Root cause: '), code(v.answer),
      text(` · ${sureWords(top?.confidence)} · citations checked by code${explains(v.blast)}`))));
    content.push(para(strong('How sure: '), text(`${howSure(top, state.kind)}.`)));
  } else {
    content.push(panel('warning', para(strong('Handed to a person: '), text(`${v.escalation || 'no verified answer'}.`)),
      ...(top ? [para(text('First suspect: '), code(top.service), text(` (${howSure(top, state.kind)}).`))] : [])));
  }
  const deployed = deployLine(state); // which deploy to roll back, when the store could say
  if (deployed) content.push(para(strong('Deploy: '), text(deployed)));
  const rb = rollbackLine(state.rollback);
  if (rb) content.push(panel(state.rollback.proves ? 'success' : 'error', para(strong('Proof by rollback. '), text(rb))));
  if (top?.reason) content.push(para(strong('Why: '), text(top.reason)));
  const whyNot = Object.entries(v.why_not || {});
  if (whyNot.length) {
    content.push(para(strong('Why not the others')));
    content.push(bullets(whyNot.map(([s, r]) => [code(s), text(`: ${r}`)])));
  }
  for (const line of [truthLine(state.truth), duelLine(state.duel)]) if (line) content.push(para(text(line)));
  if (v.ticket_note) content.push(para(strong('Ticket note (draft): '), text(v.ticket_note)));
  if (v.customer_update) {
    const flags = v.update_flags?.length ? ` Check before sending: ${v.update_flags.join('; ')}.` : '';
    content.push(para(strong('Customer update (draft for a person to send): '), text(v.customer_update + flags)));
  }
  if (state.onset) content.push(para(text(onsetLine(state.onset))));
  if (graphLine(state.graph)) content.push(para(text(graphLine(state.graph))));
  content.push(para(text(`${whereLine(state)} Review the drafts before sending.`)));
  return { type: 'doc', version: 1, content };
}

/** The same, as text for Rovo. */
export function toText(state) {
  if (!state) return 'Sherlog has not investigated this issue yet. Open the Sherlog panel to run a drill or investigate attached telemetry.';
  if (state.phase === 'failed') return `Sherlog's last run on this issue failed: ${state.error}`;
  if (state.phase !== 'done') return `Sherlog is still working on this issue (${state.phase}). Ask again in a minute.`;
  const v = state.verdict || {};
  const lines = [title(state), headline(state), deployLine(state), graphLine(state.graph), rollbackLine(state.rollback), truthLine(state.truth), duelLine(state.duel),
    feedbackLine(state.feedback), fixLine(state.fixCheck), onsetLine(state.onset)];
  if (v.causes?.[0]?.reason) lines.push(`Why: ${v.causes[0].reason}`);
  for (const [s, r] of Object.entries(v.why_not || {})) lines.push(`Why not ${s}: ${r}`);
  if (v.ticket_note) lines.push(`Ticket note (draft): ${v.ticket_note}`);
  return lines.filter(Boolean).join('\n');
}

/** Why a named service was not Sherlog's answer, from the finished run. */
export function whyNot(state, service) {
  if (!state || state.phase !== 'done') return toText(state);
  const v = state.verdict || {};
  const name = String(service || '').trim().toLowerCase();
  if (v.answer && v.answer.toLowerCase() === name) return `${v.answer} is Sherlog's answer, not a ruled-out suspect. ${headline(state)}`;
  const hit = Object.entries(v.why_not || {}).find(([s]) => s.toLowerCase() === name);
  if (hit) return `Why not ${hit[0]}: ${hit[1]}`;
  const suspects = (v.causes || []).map((c) => c.service).join(', ') || 'none';
  return `${service} was not among Sherlog's suspects (${suspects}), so nothing pointed at it.`;
}

/** A post-incident review for Confluence (ADF), written from a finished run and the issue it belongs to. */
export function toPirAdf(state, issue) {
  const v = state.verdict || {};
  const top = v.causes?.[0];
  const heading = (t) => ({ type: 'heading', attrs: { level: 2 }, content: [text(t)] });
  const nextStep = (v.ticket_note || '').split(/Next step:\s*/i)[1];
  const content = [
    para(strong('Incident: '), text(`${issue.key} · ${issue.summary}`)),
    para(text('Written by Sherlog from its investigation: a Claude agent with read-only tools, every cited tool call '
      + 'checked by plain code' + (state.rollback ? ', and the answer tested by a real rollback.' : '.'))),
    heading('Summary'),
    para(text(headline(state))),
    ...(state.feedback ? [para(strong('Team review: '), text(feedbackLine(state.feedback)))] : []),
    heading('Root cause and evidence'),
  ];
  if (top?.reason) content.push(para(text(top.reason)));
  if (deployLine(state)) content.push(para(text(deployLine(state))));
  if (v.blast?.abnormal?.length) {
    content.push(para(text(`Abnormal services: ${v.blast.abnormal.join(', ')}; the answer explains ${v.blast.explained.length} of them.`)));
  }
  const rb = rollbackLine(state.rollback);
  if (rb) content.push(heading('Proof'), para(text(rb)));
  if (state.fixCheck) content.push(heading('The fix, checked'), para(text(fixLine(state.fixCheck))));
  const whyNot = Object.entries(v.why_not || {});
  if (whyNot.length) {
    content.push(heading('What was ruled out'), bullets(whyNot.map(([s, r]) => [code(s), text(`: ${r}`)])));
  }
  if (state.truth) content.push(para(text(truthLine(state.truth))));
  if (state.trail?.length) {
    content.push(heading('Evidence trail'),
      para(text('The agent read the incident only through read-only tool calls; plain code then checked that every call a suspect cites shows that suspect abnormal.')),
      bullets(state.trail.map((c) => [code(c.id), text(` ${c.call}: ${c.saw}`)])),
      bullets((v.causes || []).slice(0, 3).map((c) => [text(c.verified ? '✓ ' : '✗ '), code(c.service),
        text(` cites ${(c.evidence || []).join(', ') || 'no call'}: ${c.verify_note || (c.verified ? 'verified' : 'rejected')}`)])));
  }
  if (v.customer_update) content.push(heading('Customer communication (draft)'), para(text(v.customer_update)));
  content.push(heading('Action items'), bullets([
    [text(nextStep ? nextStep.trim() : 'Confirm the root cause with the owning team and fix it.')],
    [text('Add an alert on the root-cause service itself, so it fires before its callers do.')],
    [text('Review this document with the team and record what to change.')],
  ]));
  return { type: 'doc', version: 1, content };
}

/** A rollback request for the team's change process (Jira ADF): what to roll back, why, what was ruled out, and
    that a person decides. Sherlog files it; it changes nothing itself. */
export function toRollbackAdf(state, issue) {
  const v = state.verdict || {};
  const top = v.causes?.[0];
  const content = [
    para(strong('Proposed change: '), text('roll back '), code(v.answer), text(' to its last good version.')),
    para(text(`Sherlog found `), code(v.answer), text(` to be the root cause of ${issue.key} (${issue.summary}): ${howSure(top, state.kind)}; `
      + 'every cited tool call checked by plain code.')),
  ];
  const deployed = deployLine(state); // the deploy this request is about, or that the store saw none
  if (deployed) content.push(para(strong('Which deploy: '), text(deployed)));
  if (top?.reason) content.push(para(strong('Why: '), text(top.reason)));
  if (top?.verify_note) content.push(para(strong('Checked by code: '), text(top.verify_note)));
  const whyNot = Object.entries(v.why_not || {});
  if (whyNot.length) content.push(para(strong('Ruled out')), bullets(whyNot.map(([s, r]) => [code(s), text(`: ${r}`)])));
  if (state.demo) {
    content.unshift(panel('note', para(strong('Demo: '), text("this request comes from Sherlog's demo monitoring store, a simulated shop. "
      + 'Nothing on your systems needs rolling back; marking it done shows how Sherlog checks a fix.'))));
  }
  content.push(panel('warning', para(text('Sherlog changed nothing. Confirm with the team that owns '), code(v.answer),
    text(', then approve or decline this request through your change process.'))));
  // only a run from monitoring has a store to read again (src/index.js, onIssueUpdated)
  if (state.kind === 'monitoring') {
    content.push(para(text(`When this request is moved to a done status, Sherlog checks by itself whether the outage stopped, and says so here and on ${issue.key}.`)));
  }
  return { type: 'doc', version: 1, content };
}
