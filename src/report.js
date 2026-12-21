// A finished run as a Jira comment (Atlassian Document Format) and as plain text for Rovo, in the panel's plain words
// (src/frontend/verdict-words.js). Drafts are marked as drafts; nothing here is sent to customers.

import { feedbackLine } from './feedback.js';
import { OUTSIDE_RECORD, sureRecord } from './calibration.js';
import { onsetLine } from './onset.js';
import { graphLine } from './callgraph.js';
import { changeToUndo, deployLine, graphDeployParts } from './deploys.js';
import { logsLine } from './loki.js';
import { warning } from './engine/shield.js';
import { entryLine } from './record-words.js';
import {
  ANYWAY_NOTE, QUIET_RECORD, RULES_FIRST, UNPROVEN, duelWords, explainsWords, firstLookLines, handoverWhy, level, metricsInWords, outsideRecord, quietWhy, readOf, readingName, rulesInstead,
  sawOf, sentence, sureFor, truthWords, unproven,
} from './frontend/verdict-words.js';
import { EXPECTED_KEPT } from './rollback.js';

/** @typedef {{ type: string, attrs?: object, content?: AdfNode[], text?: string, marks?: object[] }} AdfNode */

const pct = (x) => `${Math.round(100 * (x || 0))}%`;
const text = (t, marks) => ({ type: 'text', text: String(t), ...(marks ? { marks } : {}) });
const strong = (t) => text(t, [{ type: 'strong' }]);
const code = (t) => text(t, [{ type: 'code' }]);
const para = (...content) => ({ type: 'paragraph', content: content.filter((c) => c && c.text !== '') });
const bullets = (items) => ({ type: 'bulletList', content: items.map((c) => ({ type: 'listItem', content: [para(...c)] })) });
const panel = (panelType, ...content) => ({ type: 'panel', attrs: { panelType }, content });
const link = (t, href) => text(t, [{ type: 'link', attrs: { href } }]);
/** Why not each other suspect, one bullet each, with metric ids in words. */
const ruledOut = (whyNot) => bullets(whyNot.map(([s, r]) => [code(s), text(`: ${metricsInWords(r)}`)]));
/** The no-AI first look, as the comment and the review show it when nothing stands out. */
const firstLook = (look) => [para(strong('First look, by plain rules (no AI)')), bullets(firstLookLines(look).map((line) => [text(line)]))];

export function title(state) {
  if (state.kind === 'moriarty') return 'Sherlog vs Moriarty: a drill on a real system';
  if (state.kind === 'drill') return `Sherlog drill: ${state.service} broken with ${state.fault} on a real system`;
  if (state.kind === 'monitoring') return state.demo ? "Sherlog investigation of the demo shop's outage" : 'Sherlog investigation from your monitoring';
  if (state.kind === 'sample') return 'Sherlog investigation of a sample outage: an online shop where checkout is slow';
  return 'Sherlog investigation of the attached telemetry';
}

/** After "Root cause: X": how sure in words, that code checked the evidence, and how much of the outage it explains. */
function answerWords(state) {
  const v = state.verdict;
  const explains = explainsWords(v.blast);
  return `, ${sureFor(state, v.causes?.[0]?.confidence)}. Plain code checked its evidence${explains ? `, and it explains ${explains}` : ''}.`;
}

/** How sure, in words, with the model's own number, then what that has meant on real outages; for a run outside what
    that was measured on, nothing more: the verdict says so on its own line (OUTSIDE_RECORD). A suspect whose evidence
    failed the code check has no such record either. */
function howSure(top, state) {
  const words = sureFor(state, top?.confidence);
  const said = `${words} (the model said ${pct(top?.confidence)})`;
  return words === UNPROVEN || outsideRecord(state) ? said : `${said}. ${sentence(sureRecord(top?.confidence, state.kind))}`;
}

/** Where a person starts on a hand-over: the first suspect and how sure, or the service plain rules put first when the
    first suspect's evidence failed the code check. Null with no suspect. */
function startWith(state) {
  const top = state.verdict?.causes?.[0];
  const rules = rulesInstead(state);
  if (rules) return { service: rules, why: `${RULES_FIRST}. Claude named ${top.service}: ${howSure(top, state)}` };
  return top ? { service: top.service, why: howSure(top, state) } : null;
}

/** What the first suspect's reason is called: why, or only what Claude claimed when plain code found that its evidence
    does not show it. */
const whyLabel = (state) => (unproven(state) ? `What Claude claimed of ${state.verdict.causes[0].service}, not proven` : 'Why');

/** One line on what Sherlog concluded. */
export function headline(state) {
  const v = state.verdict;
  if (!v) return 'No verdict.';
  if (v.answer) return `Root cause: ${v.answer}${answerWords(state)}`;
  if (v.nothing) return `Nothing stands out: ${quietWhy(v.nothing)}. Sherlog names no root cause and did not ask Claude.`;
  const first = startWith(state);
  return `Handed to a person: ${handoverWhy(v.escalation, state.careful)}.${first ? ` Look at ${first.service} first: ${first.why}.` : ''}`;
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

/** After the team's rollback, did the outage stop? Then the readings written down before it, scored (heldLine). */
function fixFound(fix) {
  const held = heldLine(fix);
  const chain = chainLine(fix);
  if (fix.method === 'replay') {
    return fix.cleared
      ? `Demo store: Sherlog replayed the outage with ${fix.service} rolled back, and it stopped.${held}${chain} On your own store, this check reads the store again after your rollback.`
      : `Demo store: Sherlog replayed the outage with ${fix.service} rolled back, and it went on${fix.stillAbnormal?.length ? ` (${metricsInWords(fix.stillAbnormal.join(', '))})` : ''}. The fix did not work.${held}${rollbackShowed(fix)}${chain}`;
  }
  const still = metricsInWords((fix.stillAbnormal || []).join(', '));
  if (fix.cleared) return `After the team rolled back ${fix.service}, every reading is back to normal: the fix worked.${held}${chain}`;
  // not a verified fix: the resolve gate still waits (src/run.js symptomsStopped)
  if (fix.partly) {
    return `After the team rolled back ${fix.service}, the outage's symptoms stopped and ${fix.service} is back to normal: no `
      + `latency or error rate is abnormal. Still abnormal elsewhere: ${still}. Check those before resolving.${held}${chain}`;
  }
  return `After the team rolled back ${fix.service}, still abnormal: ${still || 'the alarm'}. The fix did not clear it.${held}${rollbackShowed(fix)}${chain}`;
}

/** Where this check stands in the incident's chain of rollbacks (src/fix-check.js keepFix). `fix.tried`: the services
    rolled back before this one, whose fix checks found the outage still going. `fix.named`: the root cause Sherlog
    named, when this rollback is of another service: once that rollback stops the outage, the answer was wrong, and
    Sherlog says so of itself (src/dashboard.js judgementOf counts it). */
function chainLine(fix) {
  const before = fix.tried?.length ? ` Rolled back before it, and the outage went on: ${fix.tried.join(', ')}.` : '';
  const wrong = fix.cleared && fix.named ? ` Sherlog had named ${fix.named} as the root cause: this fix check counts that answer as wrong.` : '';
  return `${before}${wrong}`;
}

const EXPECTED_NAMED = 3; // readings named in a sentence, before "and 2 more"
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const andMore = (all, named) => (all.length > named.length ? `; and ${all.length - named.length} more` : '');

/** How a list written before the rollback is introduced: "Signed", with the number of the record entry that holds it,
    only when that entry was written (src/fix-check.js fileRollback); else only "Written". */
const writtenBefore = (entry) => (entry ? `Signed before the rollback (entry ${entry} of the incident's record)` : 'Written before the rollback');

/** What fixed will look like, as written down when the rollback was requested (`run.expected`, src/run.js expectedOf;
    `entry`: `run.expectedEntry`): "payment error rate under 0.9%; checkout error rate under 2.3%". */
export function expectedLine(expected, entry = null) {
  if (!expected?.length) return null;
  const named = expected.slice(0, EXPECTED_NAMED).map((r) => `${readingName(r)} under ${level(r.metric, r.limit)}`);
  return `${writtenBefore(entry)}, what fixed will look like: ${named.join('; ')}${andMore(expected, named)}.`;
}

/** The readings written down before the rollback against what they read after it (`fix.expected`): how many came back
    under their limits, the first few with their numbers. The check's verdict above is never changed by it. */
function heldLine(fix) {
  const all = fix.expected;
  if (!all?.length) return '';
  const back = all.filter((r) => r.back).length;
  const named = all.slice(0, EXPECTED_NAMED)
    .map((r) => `${readingName(r)} ${r.now === null ? 'has no data now' : `is ${level(r.metric, r.now)}`}, limit ${level(r.metric, r.limit)}`);
  return ` ${writtenBefore(fix.expectedEntry)}: ${plural(all.length, 'reading')} had to come back under ${all.length === 1 ? 'its limit' : 'their limits'}, `
    + `and ${back} of ${all.length} did (${named.join('; ')}${andMore(all, named)}).`;
}

/** A rollback that did not stop the outage is an experiment with a result: what it showed, and where to look next
    (`fix.next`, src/run.js lookNext: plain code on what is still abnormal, never a second verdict). */
export function rollbackShowed(fix) {
  const { back, next, explains, of, through } = fix.next ?? {};
  if (!fix.next) return '';
  const accounts = of === 1 ? 'it is the one service still abnormal' : `it accounts for ${explains} of the ${of} services still abnormal`;
  if (back) {
    return ` What the rollback showed: ${fix.service} reads normal now and other readings are still abnormal, so the cause is `
      + `elsewhere, or ${fix.service} was only part of it. Look next at ${next}: ${accounts}.`;
  }
  if (next) {
    return ` What the rollback showed: ${fix.service} is still abnormal, and so is ${next}, which it calls${through ? ' through other services' : ''}: ${fix.service}'s `
      + `trouble may come from ${next}. Look next at ${next}: ${accounts}.`;
  }
  return ` What the rollback showed: ${fix.service} is still abnormal, and nothing it calls is slow or failing. Check that the `
    + 'rollback took effect; if it did, the fault is not in what was rolled back.';
}

const truthLine = (t) => (t ? `What was really broken: ${truthWords(t)}` : null);

// --- incident memory: earlier incidents with the same root cause (src/seen-before.js) -----------------------------

/** Whether an earlier incident's fix held: true, false, or null when it was never checked. `next`: after a rollback
    that did not stop the outage, the service its fix check said to look at next. */
export const seenFix = (held, next = null) => (held === true ? 'Fix verified'
  : held === false ? `Fix did not clear it${next ? `; its fix check said to look next at ${next}` : ''}` : 'Fix not checked');

/** An earlier incident's cause and reading: "root cause checkout's memory", "first suspect cart". */
export const seenCause = (m) => `${m.answered ? 'root cause' : 'first suspect'} ${m.service}${m.metric ? `'s ${metricsInWords(m.metric)}` : ''}`;

/** The reading is named only when every earlier incident shared it. */
const seenWhat = (seen) => (seen.sameReading ? `${seen.service}'s ${metricsInWords(seen.metric)}` : seen.service);
const earlier = (n) => `${n} earlier incident${n === 1 ? '' : 's'}`;

/** "Seen before: checkout's memory, 2 earlier incidents". */
export const seenTitle = (seen) => `Seen before: ${seenWhat(seen)}, ${earlier(seen.matches.length + seen.more)}`;

/** For Rovo, one line: "Seen before: …: INC-3 (fix verified), INC-1 (fix not checked)". Null when nothing came before. */
export function seenLine(seen) {
  if (!seen?.matches.length) return null;
  const listed = seen.matches.map((m) => `${m.issueKey} (${seenFix(m.fixHeld, m.pointedAt).toLowerCase()})`).join(', ');
  return `${seenTitle(seen)}: ${listed}${seen.more ? `, and ${seen.more} more` : ''}.`;
}

/** The review's "Seen before": each earlier incident by key, when, its cause and reading, whether its fix held, and
    its own review. No summaries: the review's readers in Confluence may not see those issues in Jira. */
function seenSection(seen) {
  if (!seen?.matches.length) return [];
  const when = (at) => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const total = seen.matches.length + seen.more;
  return [
    { type: 'heading', attrs: { level: 2 }, content: [text('Seen before')] },
    para(text(`${earlier(total)} on this site pointed at the same cause, ${seenWhat(seen)}.`
      + `${seen.more ? ` The ${seen.matches.length} most alike, the same reading first:` : ''}`)),
    bullets(seen.matches.map((m) => [text(`${m.issueKey}, ${when(m.at)}: ${seenCause(m)}. ${seenFix(m.fixHeld, m.pointedAt)}.`),
      ...(m.review ? [text(' '), link('Its review', m.review)] : [])])),
  ];
}

/** The review's "Record": Sherlog's signed record of the incident as it was checked when the review was written
    (src/record.js checkedRecord): whether it is intact, the key that signed it and the hash at its head, then each
    entry in a line. The head printed here is a copy outside the app's storage: an auditor can check that a later
    export still holds it (scripts/verify-record.mjs --head). An incident with no entry has no section. */
function recordSection(record) {
  if (!record?.entries.length) return [];
  const { check, entries } = record;
  return [
    { type: 'heading', attrs: { level: 2 }, content: [text('Record')] },
    para(text(`${check.words} Every decisive step on this incident is an entry, linked to the one before by its SHA-256 `
      + "and signed with this site's Ed25519 key, whose public key is in Sherlog settings.")),
    ...(check.ok ? [para(strong('Chain head: '), code(check.head))] : []),
    bullets(entries.map((e) => [text(entryLine(e))])),
  ];
}

/** The comment body. */
// the team's own telemetry is investigated inside Atlassian; a drill runs in Sherlog's lab on its own systems
const IN_ATLASSIAN = new Set(['upload', 'sample', 'monitoring']);

/** Where the investigation ran and how its answer is held to account. */
export function whereLine(state) {
  if (state.verdict?.nothing) return 'Read inside Atlassian by plain code, with no AI.';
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
    // a root cause is a finding, not good news: an info panel, never the green of a fix that worked
    content.push(panel('info', para(strong('Root cause: '), code(v.answer), text(answerWords(state)))));
    content.push(para(strong('How sure: '), text(`${howSure(top, state)}.`)));
  } else if (v.nothing) {
    content.push(panel('note', para(strong('Nothing stands out: '), text(`${quietWhy(v.nothing)}. Sherlog names no root cause and did not ask Claude.`))),
      ...firstLook(state.firstLook), para(text(QUIET_RECORD)),
      para(text('If this is an outage, choose Investigate with Claude anyway in the Sherlog panel; if it began before the 10 minutes '
        + 'Sherlog read, investigate again there with the time it started.')));
  } else {
    const first = startWith(state);
    content.push(panel('warning', para(strong('Handed to a person: '), text(`${handoverWhy(v.escalation, state.careful)}.`)),
      ...(first ? [para(text('Look at '), code(first.service), text(` first: ${first.why}.`))] : [])));
  }
  if (outsideRecord(state)) content.push(panel('warning', para(text(OUTSIDE_RECORD))));
  if (v.tampering) content.push(panel('warning', para(strong('Possible tampering: '), text(warning(v.tampering)))));
  if (state.anyway) content.push(para(text(ANYWAY_NOTE)));
  const deployed = deployLine(state); // which deploy to roll back, when the store could say
  if (deployed) content.push(para(strong('Deploy: '), text(deployed)));
  const logs = logsLine(state.logs); // what a run from monitoring read of the logs, with a Loki in settings
  if (logs) content.push(para(strong('Logs: '), text(logs)));
  const rb = rollbackLine(state.rollback);
  if (rb) content.push(panel(state.rollback.proves ? 'success' : 'error', para(strong('Proof by rollback. '), text(rb))));
  if (top?.reason) content.push(para(strong(`${whyLabel(state)}: `), text(top.reason)));
  const whyNot = Object.entries(v.why_not || {});
  if (whyNot.length) content.push(para(strong('Why not the others')), ruledOut(whyNot));
  for (const line of [truthLine(state.truth), duelWords(state.duel)]) if (line) content.push(para(text(line)));
  if (v.ticket_note) content.push(para(strong('Ticket note (draft): '), text(v.ticket_note)));
  if (v.customer_update) {
    const flags = v.update_flags?.length ? ` Check before sending: ${v.update_flags.join('; ')}.` : '';
    content.push(para(strong('Customer update (draft for a person to send): '), text(v.customer_update + flags)));
  }
  if (state.onset) content.push(para(text(onsetLine(state.onset))));
  if (graphLine(state.graph)) content.push(para(text(graphLine(state.graph))));
  content.push(para(text(v.nothing ? whereLine(state) : `${whereLine(state)} Review the drafts before sending.`)));
  return { type: 'doc', version: 1, content };
}

/** The same, as text for Rovo; `seen`, earlier incidents with the same root cause (src/seen-before.js). */
export function toText(state, seen = null) {
  if (!state) return 'Sherlog has not investigated this issue yet. Open the Sherlog panel to run a drill or investigate attached telemetry.';
  if (state.phase === 'failed') return `Sherlog's last run on this issue failed: ${state.error}`;
  if (state.phase !== 'done') return `Sherlog is still working on this issue (${state.phase}). Ask again in a minute.`;
  const v = state.verdict || {};
  const lines = [title(state), headline(state), outsideRecord(state) ? OUTSIDE_RECORD : null,
    v.tampering ? `Possible tampering: ${warning(v.tampering)}` : null,
    ...(v.nothing ? ['First look, by plain rules (no AI):', ...firstLookLines(state.firstLook)] : []),
    state.anyway ? ANYWAY_NOTE : null, deployLine(state), state.logs ? `Logs: ${logsLine(state.logs)}` : null, graphLine(state.graph), rollbackLine(state.rollback), truthLine(state.truth), duelWords(state.duel),
    feedbackLine(state.feedback), fixLine(state.fixCheck), seenLine(seen), onsetLine(state.onset)];
  if (v.causes?.[0]?.reason) lines.push(`${whyLabel(state)}: ${v.causes[0].reason}`);
  for (const [s, r] of Object.entries(v.why_not || {})) lines.push(`Why not ${s}: ${metricsInWords(r)}`);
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
  if (hit) return `Why not ${hit[0]}: ${metricsInWords(hit[1])}`;
  const suspects = (v.causes || []).map((c) => c.service).join(', ') || 'none';
  return `${service} was not among Sherlog's suspects (${suspects}), so nothing pointed at it.`;
}

/** The rollbacks before the last one, each with what its fix check showed (`run.tried`, src/fix-check.js): for the
    review and for the next rollback request. Nothing when there were none. */
function triedParts(tried) {
  if (!tried?.length) return [];
  return [para(strong('Rolled back before, and the outage went on')),
    bullets(tried.map((t) => [code(t.service), text(` (${t.rollbackKey}).${rollbackShowed({ service: t.service, next: t.next })}`)]))];
}

/** A post-incident review for Confluence (ADF), written from a finished run and the issue it belongs to, with the
    earlier incidents that had the same root cause (`seen`, src/seen-before.js) and the incident's signed record
    (`record`, src/record.js checkedRecord). */
export function toPirAdf(state, issue, seen = null, record = null) {
  const v = state.verdict || {};
  const top = v.causes?.[0];
  const heading = (t) => ({ type: 'heading', attrs: { level: 2 }, content: [text(t)] });
  const nextStep = (v.ticket_note || '').split(/Next step:\s*/i)[1];
  const content = [
    para(strong('Incident: '), text(`${issue.key} · ${issue.summary}`)),
    para(text(v.nothing ? 'Written by Sherlog from its first look: plain code read the monitoring, nothing stood out, and Claude was not asked.'
      : 'Written by Sherlog from its investigation. A Claude agent read the incident with read-only tools, and plain '
      + `code checked every call it cited.${state.rollback ? ' A real rollback tested the answer.' : ''}`)),
    heading('Summary'),
    para(text(headline(state))),
    ...(state.feedback ? [para(strong('Team review: '), text(feedbackLine(state.feedback)))] : []),
    heading(v.nothing ? 'What Sherlog saw' : 'Root cause and evidence'),
  ];
  if (v.nothing) content.push(...firstLook(state.firstLook), para(text(QUIET_RECORD)));
  if (top?.reason) content.push(para(...(unproven(state) ? [strong(`${whyLabel(state)}: `)] : []), text(top.reason)));
  if (deployLine(state)) content.push(para(text(deployLine(state))));
  if (v.blast?.abnormal?.length) {
    content.push(para(text(`Abnormal services: ${v.blast.abnormal.join(', ')}. The answer explains ${explainsWords(v.blast)}.`)));
  }
  const rb = rollbackLine(state.rollback);
  if (rb) content.push(heading('Proof'), para(text(rb)));
  if (state.fixCheck || state.tried?.length) {
    content.push(heading('The fix, checked'), ...triedParts(state.tried), ...(state.fixCheck ? [para(text(fixLine(state.fixCheck)))] : []));
  }
  const whyNot = Object.entries(v.why_not || {});
  if (whyNot.length) content.push(heading('What was ruled out'), ruledOut(whyNot));
  if (state.truth) content.push(para(text(truthLine(state.truth))));
  if (state.trail?.length) {
    content.push(heading('Evidence trail'),
      para(text('The agent read the incident only through these read-only calls. Plain code then checked that every call a suspect cites shows that suspect abnormal.')),
      bullets(state.trail.map((c) => [code(c.id), text(` ${readOf(c.call)}: ${sawOf(c.saw)}`)])),
      bullets((v.causes || []).slice(0, 3).map((c) => [text(c.verified ? '✓ ' : '✗ '), code(c.service),
        text(` cites ${(c.evidence || []).join(', ') || 'no call'}: ${c.verify_note || (c.verified ? 'verified' : 'rejected')}`)])));
  }
  if (v.customer_update) content.push(heading('Customer communication (draft)'), para(text(v.customer_update)));
  content.push(...seenSection(seen));
  content.push(...recordSection(record));
  content.push(heading('Action items'), bullets([
    [text(nextStep ? nextStep.trim() : v.nothing ? 'Find what opened this incident: nothing in the monitoring Sherlog read stood out.'
      : 'Confirm the root cause with the owning team and fix it.')],
    [text(v.nothing ? 'If no outage was going on, tune the alert or the process that opened this incident.'
      : 'Add an alert on the root-cause service itself, so it fires before its callers do.')],
    [text('Review this document with the team and record what to change.')],
  ]));
  return { type: 'doc', version: 1, content };
}

/** A rollback request for the team's change process (Jira ADF): what to roll back, why, what was ruled out, and
    that a person decides. Sherlog files it; it changes nothing itself. `graph`, the production deploy and pull request
    Teamwork Graph showed the person filing it (src/teamwork-graph.js), with their links. */
export function toRollbackAdf(state, issue, graph = null, expected = null, chain = null) {
  const v = state.verdict || {};
  const top = v.causes?.[0];
  const service = chain?.service ?? v.answer;
  const tried = chain?.tried ?? [];
  const undo = changeToUndo(state); // the change named for the answer, by its kind and revision, when it is sure
  // a request for another service than the root cause named says why it is asked, and claims none of the answer's evidence
  const content = service !== v.answer ? [
    para(strong('Proposed change: '), text('roll back '), code(service), text(' to its last good version.')),
    chain.wrongFirst
      ? para(text('Sherlog named '), code(v.answer), text(` as the root cause of ${issue.key} (${issue.summary}), not `), code(service),
        text(`. This request rolls back ${service} first on purpose, on the demo store, to show what Sherlog says when a rollback does not stop the outage.`))
      : para(text(`A rollback for ${issue.key} (${issue.summary}) did not stop the outage, and its fix check said to look next at `), code(service),
        text('. Plain code read what was still abnormal: no AI was asked, and this is where to look next, not a second verdict.')),
  ] : [
    para(strong('Proposed change: '), text('roll back '), code(v.answer), text(` to its last good version${undo ? `: undo ${undo}` : ''}.`)),
    para(text(`Sherlog found `), code(v.answer), text(` to be the root cause of ${issue.key} (${issue.summary}). How sure: `
      + `${howSure(top, state)}. Plain code checked every call cited for it.`)),
    ...(outsideRecord(state) ? [para(text(OUTSIDE_RECORD))] : []),
  ];
  if (service === v.answer) {
    const deployed = deployLine(state); // the deploy this request is about, or that the store saw none
    if (graph) content.push(para(strong('Deployed: '), ...graphDeployParts(graph).map((p) => (p.href ? link(p.text, p.href) : text(p.text)))));
    if (deployed) content.push(para(strong('Which deploy: '), text(deployed)));
    if (top?.reason) content.push(para(strong('Why: '), text(top.reason)));
    if (top?.verify_note) content.push(para(strong('Checked by code: '), text(top.verify_note)));
    const whyNot = Object.entries(v.why_not || {});
    if (whyNot.length) content.push(para(strong('Ruled out')), ruledOut(whyNot));
  }
  content.push(...triedParts(tried));
  // written before the first rollback: every fix check is scored against this list. That the record holds it is said
  // where it is known (expectedLine, heldLine): this text is filed before the record's entry is written
  if (expected?.length) {
    content.push(para(strong('What fixed will look like: '), text(`${tried.length ? 'written before the first rollback, and it still stands. ' : 'written now, before the rollback. '}`
      + `${expected.length === 1 ? 'This reading is' : `These ${expected.length} readings are`} ${expected.length >= EXPECTED_KEPT ? 'the most ' : ''}${tried.length ? 'abnormal in the incident' : 'abnormal now'} and must come back under `
      + `${expected.length === 1 ? 'its limit' : 'their limits'}; the fix check is scored against this list, and still judges every other reading.`)),
    bullets(expected.map((r) => [code(r.service), text(` ${readingName(r).slice(r.service.length + 1)}: under ${level(r.metric, r.limit)} `
      + `(${tried.length ? 'in the incident' : 'now'} ${level(r.metric, r.now)}, about ${level(r.metric, r.healthy)} when healthy)`)])));
  }
  if (state.demo) {
    content.unshift(panel('note', para(strong('Demo: '), text("this request comes from Sherlog's demo monitoring store, a simulated shop. "
      + 'Nothing on your systems needs rolling back; marking it done shows how Sherlog checks a fix.'))));
  }
  content.push(panel('warning', para(text('Sherlog changed nothing. Confirm with the team that owns '), code(service),
    text(', then approve or decline this request through your change process.'))));
  // only a run from monitoring has a store to read again (src/triggers.js, onIssueUpdated)
  if (state.kind === 'monitoring') {
    content.push(para(text(`When this request is moved to a done status, Sherlog checks by itself whether the outage stopped, and says so here and on ${issue.key}.`)));
  }
  return { type: 'doc', version: 1, content };
}
