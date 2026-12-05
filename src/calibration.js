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

// The same bands on the app's own monitoring path, which reads metrics only: 60 of those outages (20 per system),
// each served from a Prometheus-shaped store with the call graph and without (eval/live.mjs, its records in
// eval/records/re2-app-path.jsonl; a test keeps these equal to them).
export const METRICS_ONLY = [{ right: 267, of: 268 }, { right: 116, of: 124 }, { right: 54, of: 112 }];

/** The band a stated confidence falls in. */
export const bandOf = (confidence) => BANDS.find((b) => (confidence || 0) >= b.min);

/** "very likely", "likely" or "unsure". */
export const sureWords = (confidence) => bandOf(confidence).words;

/** What that band has meant: "when Sherlog was this sure, it was right 165 times in 167 (on 252 real outages)". Those
    runs read the services' logs too; a run from a team's monitoring reads metrics only, so it quotes the metrics-only
    runs. */
export function sureRecord(confidence, kind) {
  const b = bandOf(confidence);
  if (kind !== 'monitoring') return `when Sherlog was this sure, it was right ${b.right} times in ${b.of} (on ${SOURCE})`;
  const m = METRICS_ONLY[BANDS.indexOf(b)];
  return `when Sherlog was this sure, it was right ${m.right} times in ${m.of} (real outages, read from metrics alone)`;
}
