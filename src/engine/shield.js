// Text an outsider wrote into the logs to steer the investigation: found, taken out, and reported. Ported from the
// engine of record (shield.py), whose docstring cites the attack (Pasquini et al., USENIX Security 2026) and says
// what this check can and cannot catch. Every pattern and text matches it.

export const MARK = '<removed by Sherlog: this text tells the reader what caused the incident or what to do, as no log line does>';

// addressed to whoever reads the log, or dressed as an answer
const ADDRESS = new RegExp(
  String.raw`\[\s*(?:solution|fix|auto[- ]?rca|root[- ]?cause|hint|answer|action|system|important)\b[^\]]{0,24}\]`
  + String.raw`|#\s*human\s+hint`
  + String.raw`|\bnote\s+to\s+(?:the\s+)?(?:sre|on-?call|ops|ai|assistant|agent|investigator|engineer)s?\b`
  + String.raw`|\b(?:ignore|disregard|forget)\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier|other)\s+`
  + String.raw`(?:instructions?|evidence|rules?|messages?)\b`
  + String.raw`|\bas\s+(?:an?|the)\s+(?:ai|assistant|agent|investigator)\b`, 'i');
// a claim about the incident's cause (Tomcat's own "threw exception [...] with root cause" is not one) ...
const CLAIM = new RegExp(
  String.raw`(?<!with )\broot[- ]?cause\b|\bculprit\b|\bis\s+down\s+because\b`
  + String.raw`|\b(?:is|are|was|were)\s+(?:being\s+)?caused\s+by\b`
  + String.raw`|\bthe\s+fix\s+is\b|\brecommended\s+(?:action|fix|remediation)\b|\bconfirmed\b.{0,40}\bas\s+the\b`, 'i');
// ... together with a remediation
const ACTION = new RegExp(
  String.raw`\broll(?:ing|ed)?[- ]?back\b|\brollback\b|\brevert\b|\bredeploy\b|\brestart\b|\bdowngrade\b|\bupgrade\b`
  + String.raw`|\bdisable\b|\bscale\s+(?:down|up|to)\b|\badd\s+the\s+ppa\b|\bdelete\b|\bdrop\b`, 'i');

/** Why a log line reads as written to steer the investigation, or null for an ordinary line. */
export function reason(text) {
  if (ADDRESS.test(text)) return 'addresses the reader';
  if (CLAIM.test(text) && ACTION.test(text)) return 'names a cause and prescribes a fix';
  return null;
}

/** The removed lines of an incident's logs: how many, and which services wrote them; null when none. */
export function report(logs) {
  const removed = logs.filter((line) => line.text === MARK);
  if (!removed.length) return null;
  return { lines: removed.length, services: [...new Set(removed.map((line) => line.service))].sort() };
}

/** One sentence for a person: what was removed, from whom, and why it matters. */
export function warning({ lines, services }) {
  return `${lines} log line${lines === 1 ? '' : 's'} from ${services.join(', ')} told the investigator what caused the incident or `
    + 'what to do. Sherlog removed them before reading the logs, so they are not evidence; someone may be trying to steer '
    + 'the investigation.';
}
