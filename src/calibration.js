// How often Sherlog's first suspect was right, by how sure the model said it was: the engine's recorded auto-route
// runs on the 252 held-out real outages of RCAEval RE2 (runs/real-benchmark/test/auto.jsonl in the engine's
// repository), scored as the benchmark's own evaluator scores them (eval/score.mjs recomputes these from
// eval/records, and a test keeps them equal). Shown in words and bands rather than the model's own number, which it
// rounds: 0.85 in 93 of the 252.

export const SOURCE = '252 real outages';
export const BANDS = [
  { min: 0.85, words: 'very likely', right: 165, of: 167 },
  { min: 0.8, words: 'likely', right: 43, of: 47 },
  { min: 0, words: 'unsure', right: 24, of: 38 }, // under 80%: always handed to a person
];

/** The band a stated confidence falls in. */
export const bandOf = (confidence) => BANDS.find((b) => (confidence || 0) >= b.min);

/** "very likely", "likely" or "unsure". */
export const sureWords = (confidence) => bandOf(confidence).words;

/** What that band has meant: "suspects this sure were right 165 times in 167 on 252 real outages". Those runs read
    the services' logs too; a run from a team's monitoring reads metrics only, so its sentence says so. */
export function sureRecord(confidence, kind) {
  const b = bandOf(confidence);
  const said = `suspects this sure were right ${b.right} times in ${b.of} on ${SOURCE}`;
  return kind === 'monitoring' ? `${said}, read with their logs (from your monitoring Sherlog reads metrics only)` : said;
}
