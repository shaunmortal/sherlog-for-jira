// The automatic path: Jira's avi:jira:created:attachment event carries the attachment's id, issueId, fileName and
// size, so a sherlog-incident/1 file attached to an issue (when it is created, in a comment, or later) is enough.
export const FORMAT = 'sherlog-incident/1';
export const MAX_ATTACHMENT_BYTES = 2_000_000; // Sherlog's own upload limit

/** Worth reading: a JSON attachment on an issue, small enough for Sherlog. Its content is checked afterwards. */
export function maybeTelemetry(attachment) {
  return !!attachment?.id && !!attachment?.issueId && /\.json$/i.test(attachment.fileName || '')
    && Number(attachment.size || 0) <= MAX_ATTACHMENT_BYTES;
}

/** The cloud id from a resolver's context, or from a trigger's install context (ari:cloud:jira::site/<id>). */
export function cloudIdOf(context) {
  return context?.cloudId || String(context?.installContext || '').split('/').pop() || 'unknown';
}
