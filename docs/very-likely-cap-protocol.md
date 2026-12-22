# Pre-registered: a guard on "very likely" when nothing hurts

Written 2026-12-05, on main at c1ba139, before any figure below was computed. Seen before writing: the README's
published figures and the records' fields. Not seen: any guard's effect on any record.

## The question

On quiet windows with no fault, Claude named a service on its own 28 times in the 46 whose alarm fired, 13 of them
"very likely" (confidence 0.85 or more); with the cause out of sight, 27 of 56, 13 "very likely"
(`eval/records/controls-ai.jsonl`). Can a deterministic guard on the telemetry stop "very likely" when no service's
latency or error rate is abnormal, at little cost on real outages? Measured offline from committed records and
fixtures only: no model call.

## Signals: the engine's own rules, nothing tuned

Each is computed on the Incident the app reads (`eval/app-path.mjs` `appIncident`, the four metrics, with the case's
call graph unless a condition says without). A signal does not apply when no service reports latency or error rate.

- **L, the last minute read.** No service's `latency_ms` or `error_rate` has its last minute (12 ticks) at 3 standard
  deviations or more above its healthy level: `stillAbnormal(inc, inc)` restricted to those two, as
  `quietSigns(inc).requestsHurt` in `src/nothing-stands-out.js` (empty list) and the fix check use it.
- **W, the window Claude read.** No service's `latency_ms` or `error_rate` is at 3 standard deviations or more on at
  least 3 ticks from the alarm to `now`: `sustained(inc, s, PROPAGATING)` in `src/engine/checks.js`, the blast-radius
  check's rule for whether a service's slowness or failures reach its callers.
- **FRONT.** W restricted to entry points, the services nobody calls in the call graph read (the engine's "nobody
  (entry point)"). Without a call graph every service is one, so FRONT is W.
- **OWN.** W restricted to the service the verdict names first (the answer, else the first suspect).

Thresholds are the engine's: `EVIDENCE_Z` 3, `ALARM_SUSTAIN_TICKS` 3, the last 12 ticks, the 0.85 and 0.80 bands.
Nothing is fitted, so there is no threshold to tune; the design/held-out split below checks the choice of variant.

## Actions

- **CAP.** The first suspect cannot be said "very likely": a stated 0.85 or more is said and banded as "likely".
  Answer or hand-over unchanged.
- **HAND.** The verdict hands over to a person, keeping its first suspect, whatever the stated confidence.

## Variants

| | Fires when | Action |
|---|---|---|
| V1 (primary) | L | CAP |
| V2 | W | CAP |
| V3 | L | HAND |
| V4 | W | HAND |
| V5 | FRONT | CAP |
| V6 | OWN | CAP |

Also computed, as a check and not a variant: V1 "unless the named service's own reading is abnormal" (its strongest
reading's window z-score at 3 or more). Expected to void the guard, since the verifier accepts a suspect only when a
call showed it abnormal.

## Data

- **Design, with Claude's answers:** the frozen 60-case sample (`eval/app-path.mjs` `frozenSample`, 20 per system):
  quiet windows and hidden causes (`controls-ai.jsonl`), the 60 real outages from metrics with the call graph and
  without (`re2-app-path.jsonl`), with Loki's logs (`re2-app-path-logs.jsonl`), and the stability runs (30 outages
  three times, reported only).
- **Held out:** the other 192 RE2 cases. Claude's answers on this app's path were never recorded there. Measured: how
  often each signal fires (quiet: L only, from `nothing-stands-out-quiet.jsonl` `requests_hurt`, the held-out quiet
  telemetry not being committed; hidden and real: L and W from the fixtures), and on real outages, the right answers
  the engine of record's runs (`re2-sherlog.jsonl`) would have lost.
- **Late start:** the 252 real outages read 15, 30 and 60 s late (`eval/nothing-stands-out.mjs` `lateRows`' windows).

## The bar, fixed now

A CAP variant passes when all hold:
1. **Benefit.** On the design quiet windows, it takes "very likely" from at least 7 of the 13 services Claude named
   alone at that level (a majority).
2. **Cost, design.** On the design real outages, pooled over the three conditions (metrics with the call graph,
   without, with logs), it says "likely" instead of "very likely" for at most 5% of the right answers given alone at
   "very likely".
3. **Cost, held out.** The same, at most 5%, for the engine of record's right answers alone at "very likely" on the
   192 held-out outages.
4. **Calibration.** With the guard applied, the bands the verdicts quote (`src/calibration.js` `BANDS` and
   `METRICS_ONLY`) stay in order: "very likely" right at least as often as "likely", and "likely" as "unsure".

A HAND variant passes when all hold:
1. **Benefit.** On the design quiet windows, it hands over at least 14 of the 28 services Claude named alone.
2. **Cost, design.** At most 2% of the right answers given alone, pooled over the three conditions, handed over.
3. **Cost, held out.** At most 2% of the engine of record's right answers alone on the 192 held-out outages.

**Late start.** Read 30 s late, the passing variant must fire on at most 10% of the 252 real outages whose alarm
fires, or it is not shipped (as "nothing stands out" is off for this reason, a guard that is on must not have it).

## What ships

V1 if it passes. Otherwise the first of V2, V5, V6, V3, V4 that passes on the design data and on every held-out
check computable for it. If none passes, nothing ships: the measurement goes into the README as a negative result.
Hidden-cause figures are reported, not part of the bar: with the cause out of sight its callers are usually slow, so
a guard on "no latency or error rate abnormal" is not expected to catch those.

## Outcome (added after the measurement, the protocol above unchanged)

No variant passed, so nothing ships. V1 passed the benefit, design and calibration bars and failed the held-out one;
every other variant failed on cost. The figures are in [ACCURACY.md](ACCURACY.md) ("When there is nothing to find", "A guard on
'very likely'"), computed by `eval/score.mjs` `capFigures` from `eval/records/very-likely-cap.jsonl` and bound to the
docs by `test/readme-figures.test.js`; `test/eval-very-likely-cap.test.js` checks each variant against this bar.

What ships instead is not a guard: on a run where L fires, the verdict keeps its answer, how sure and any hand-over,
and says in place of the calibration record that the run is outside what that record covers (ACCURACY.md, "Outside the
measured record"; `src/calibration.js` `OUTSIDE_RECORD`, measured by `eval/score.mjs` `outsideFigures`).
