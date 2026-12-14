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

/** A log line as one line that cannot pass for the fence around log text: each line break shown as \\n, so a stack
    trace stays readable but text after a break cannot pose as a line of its own, and each run of three or more < or >
    cut to two. */
export function plain(text) {
  // eslint-disable-next-line no-control-regex -- \x1c-\x1e and \x85 break lines too, as Python's splitlines() has them
  return text.replace(/\r\n|[\r\n\v\f\x1c-\x1e\x85\u2028\u2029]/g, '\\n').replace(/<{3,}|>{3,}/g, (m) => m.slice(0, 2));
}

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

/** Whom each service's log lines may implicate: what it calls, directly or through others, and every service no
    traced call reaches (a database or a queue the traces do not see). A real line naming another service names one
    of these; a line naming any other implicates only its writer. */
export function blameable(callees) {
  const called = new Set(Object.values(callees).flat());
  const untraced = Object.keys(callees).filter((s) => !called.has(s));
  const below = (service) => {
    const seen = new Set();
    const todo = [...callees[service]];
    while (todo.length) {
      const s = todo.pop();
      if (!seen.has(s)) {
        seen.add(s);
        todo.push(...(callees[s] ?? []));
      }
    }
    return seen;
  };
  return Object.fromEntries(Object.keys(callees).map((s) => [s, new Set([...below(s), ...untraced])]));
}
