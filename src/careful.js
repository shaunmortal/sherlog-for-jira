// A higher bar after a wrong answer. Sherlog names a root cause on its own when the model is at least 80% sure
// (src/engine/tools.js). Once one of its own answers on a site is judged wrong there, by the team's word or by the
// fix check after their rollback (src/dashboard.js judgementOf), it asks 85% of itself on that site, the "very likely"
// band of src/calibration.js, until RIGHT_TO_RELAX of its answers there are judged right. Only the team's own
// telemetry counts and is held to it: a run from their monitoring or from a file of theirs, never a demo, a drill or
// the sample outage. What the higher bar does on the benchmark is measured (eval/score.mjs barFigures); whether a
// wrong answer on a site predicts another there is not.
import { percent } from './engine/pynum.js';

export const CAREFUL_BAR = 0.85;
export const RIGHT_TO_RELAX = 3;
/** The kinds of run whose answers are judged, and held to the higher bar. */
export const OWN_KINDS = ['monitoring', 'upload'];

/** The finished verdict under the higher bar: an answer the model was less than CAREFUL_BAR sure of goes to a person
    with its first suspect, worded as the engine words one under its own bar. Any other verdict is as it came. */
export function raiseBar(verdict) {
  const top = verdict.causes?.[0];
  if (!verdict.answer || !top || top.confidence >= CAREFUL_BAR) return verdict;
  return { ...verdict, answer: null, escalation: `confidence ${percent(top.confidence)} is below ${percent(CAREFUL_BAR)}` };
}

/** Whether `escalation` is a hand-over the higher bar made. */
export const raised = (escalation) => String(escalation ?? '').endsWith(`is below ${percent(CAREFUL_BAR)}`);

const soFar = ({ right, need }) => `until ${need} of its answers here are judged right (${right} so far)`;

/** Why the bar is higher, as a sentence to follow the hand-over it made. `careful` is {since, right, need}. */
export const carefulWhy = (careful) => `It asks for ${percent(CAREFUL_BAR)}, not 80%, on this site since its answer on ${careful.since} was judged wrong, ${soFar(careful)}`;

/** The same for the dashboard, where no one incident is being read. */
export const carefulNote = (careful) => `For now it hands over when under ${percent(CAREFUL_BAR)} sure, not 80%: its answer on ${careful.since} was judged wrong, `
  + `and it stays careful ${soFar(careful)}.`;
