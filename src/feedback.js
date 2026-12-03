// The team's word on a verdict: was Sherlog right, and if not, what the real cause was. Only for verdicts whose
// truth Sherlog cannot know by itself (an uploaded or sample outage); a drill's truth comes from the lab.

const MAX_CAUSE_CHARS = 80;

/** A person's feedback, checked: a yes, or a no with the real cause if they named one. Throws with the reason. */
export function cleanFeedback(input, run) {
  if (!run || run.phase !== 'done') throw new Error('There is no finished verdict on this issue to review yet.');
  if (typeof input?.right !== 'boolean') throw new Error('Say whether Sherlog was right.');
  if (input.right) return { right: true, cause: null };
  return { right: false, cause: String(input.cause ?? '').trim().slice(0, MAX_CAUSE_CHARS) || null };
}

/** One line on what the team said, for the panel, Rovo and the review; null when nobody has said. */
export function feedbackLine(feedback) {
  if (!feedback) return null;
  if (feedback.right) return 'The team confirmed this verdict.';
  return `The team marked this verdict wrong${feedback.cause ? `: the real cause was ${feedback.cause}` : ''}.`;
}
