// Which attachments an issue event added, newest last: from the change log of an update, so the app reacts only to
// a file someone just attached. (An issue created with files attached is read through the REST API instead.)
export const FORMAT = 'sherlog-incident/1';

export function addedJsonAttachments(event) {
  return (event?.changelog?.items || [])
    .filter((i) => (i.field === 'Attachment' || i.fieldId === 'attachment') && i.to && /\.json$/i.test(i.toString || ''))
    .map((i) => String(i.to));
}

/** The cloud id from a resolver's context, or from a trigger's install context (ari:cloud:jira::site/<id>). */
export function cloudIdOf(context) {
  return context?.cloudId || String(context?.installContext || '').split('/').pop() || 'unknown';
}
