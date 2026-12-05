// The automatic path: Jira's avi:jira:created:attachment event carries the attachment's id, issueId, fileName and
// size, so a sherlog-incident/1 file attached to an issue (when it is created, in a comment, or later) is enough.
export const FORMAT = 'sherlog-incident/1';
export const MAX_ATTACHMENT_BYTES = 2_000_000; // Sherlog's own upload limit

/** Worth reading: a JSON attachment on an issue, small enough for Sherlog. Its content is checked afterwards. */
export function maybeTelemetry(attachment) {
  return !!attachment?.id && !!attachment?.issueId && /\.json$/i.test(attachment.fileName || '')
    && Number(attachment.size || 0) <= MAX_ATTACHMENT_BYTES;
}

// The 10 minutes after a rollback, for an incident investigated from an attached file (a store Atlassian cannot reach,
// pushed by scripts/push-incident.mjs): a sherlog-incident/1 document with two more fields, "window": "after" and
// "incident", the key of the incident it belongs to. The rest is read by the engine as any document is.
const AFTER = 'after';
export const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-[1-9]\d*$/;

/** The after-window document of `incident`, from a document of 10 minutes. */
export const afterWindow = (doc, incident) => ({ ...doc, window: AFTER, incident });

/** Whether a document says which 10 minutes it holds. An incident's own say nothing, so a `window` field sends a
    document to the fix check (src/fix-check.js verifyAttachedFix), which refuses any but an after-window. */
export const saysWindow = (doc) => Object.hasOwn(doc, 'window');

/** An after-window's incident and its 10 minutes as the engine reads them (the two fields taken off), or why not. */
export function readAfterWindow(doc) {
  const { window, incident, ...rest } = doc;
  if (window !== AFTER) {
    return { error: `"window" must be "${AFTER}", for the 10 minutes after the rollback; the incident's own 10 minutes leave it out.` };
  }
  if (typeof incident !== 'string' || !ISSUE_KEY.test(incident)) {
    return { error: '"incident" must be the key of the incident these 10 minutes come after, such as OPS-42.' };
  }
  return { incident, doc: rest };
}

/** The cloud id from a resolver's context, or from a trigger's install context (ari:cloud:jira::site/<id>). */
export function cloudIdOf(context) {
  return context?.cloudId || String(context?.installContext || '').split('/').pop() || 'unknown';
}
