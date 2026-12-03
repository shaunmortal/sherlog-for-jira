// A finished run as a Jira comment (Atlassian Document Format) and as plain text for Rovo. Drafts are marked as
// drafts; nothing here is sent to customers.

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
  return 'Sherlog investigation of the attached telemetry';
}

function explains(blast) {
  return blast?.abnormal?.length ? ` · explains ${blast.explained.length} of the ${blast.abnormal.length} abnormal services` : '';
}

/** One line on what Sherlog concluded. */
export function headline(state) {
  const v = state.verdict;
  const top = v?.causes?.[0];
  if (!v) return 'No verdict.';
  if (v.answer) return `Root cause: ${v.answer} · ${pct(top?.confidence)} sure · citations checked by code${explains(v.blast)}`;
  const first = top ? ` First suspect: ${top.service} (${pct(top.confidence)} sure).` : '';
  return `Handed to a person: ${v.escalation || 'no verified answer'}.${first}`;
}

function rollbackLine(rb) {
  if (!rb) return null;
  return rb.proves
    ? `Rolled back ${rb.service} on the running system: the outage stopped.`
    : `Rolled back ${rb.service} on the running system: the outage kept going${rb.stillAlarming.length ? ` (${rb.stillAlarming.join(', ')})` : ''}.`;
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
export function toAdf(state) {
  const v = state.verdict || {};
  const top = v.causes?.[0];
  const content = [{ type: 'heading', attrs: { level: 3 }, content: [text(title(state))] }];
  if (v.answer) {
    content.push(panel('success', para(strong('Root cause: '), code(v.answer),
      text(` · ${pct(top?.confidence)} sure · citations checked by code${explains(v.blast)}`))));
  } else {
    content.push(panel('warning', para(strong('Handed to a person: '), text(`${v.escalation || 'no verified answer'}.`)),
      ...(top ? [para(text('First suspect: '), code(top.service), text(` (${pct(top.confidence)} sure).`))] : [])));
  }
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
  content.push(para(text('Sherlog investigates with read-only tools; plain code checks every citation. Review the drafts before sending.')));
  return { type: 'doc', version: 1, content };
}

/** The same, as text for Rovo. */
export function toText(state) {
  if (!state) return 'Sherlog has not investigated this issue yet. Open the Sherlog panel to run a drill or investigate attached telemetry.';
  if (state.phase === 'failed') return `Sherlog's last run on this issue failed: ${state.error}`;
  if (state.phase !== 'done') return `Sherlog is still working on this issue (${state.phase}). Ask again in a minute.`;
  const v = state.verdict || {};
  const lines = [title(state), headline(state), rollbackLine(state.rollback), truthLine(state.truth), duelLine(state.duel)];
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
