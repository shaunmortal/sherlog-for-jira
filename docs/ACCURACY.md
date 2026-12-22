# How accurate is Sherlog

The [README](../README.md#how-accurate-is-it) gives the headline figures. This page gives every figure behind them,
with the controls, the runs that failed, the guards measured and not shipped, the fix check's own measurement and the
limits. CI recomputes each figure from the committed records in [`eval/records/`](../eval/records) and fails if this
page, the README or the other docs say anything else ([`test/readme-figures.test.js`](../test/readme-figures.test.js)).

**Contents:** [The benchmarks](#the-benchmarks) ·
[From your monitoring, on metrics alone](#from-your-monitoring-on-metrics-alone) ·
[With Loki's logs](#from-your-monitoring-with-lokis-logs) · [A failed run is not an answer](#a-failed-run-is-not-an-answer) ·
[The design matters](#the-design-matters-not-just-the-model) · [Limits](#limits-of-the-benchmark-figures) ·
[When it hands over](#when-sherlog-answers-and-when-it-hands-over) ·
[When there is nothing to find](#when-there-is-nothing-to-find) · [Nothing stands out](#nothing-stands-out) ·
[A guard on "very likely"](#a-guard-on-very-likely-measured-and-not-shipped) ·
[Outside the measured record](#outside-the-measured-record-said-not-hidden) ·
[Does "the fix is verified" mean it?](#does-the-fix-is-verified-mean-it) ·
[Check every number](#check-every-number-here-in-this-repository-with-no-api-key)

## The benchmarks

These numbers were measured with Sherlog's engine of record (Python), on the same two models: Claude Haiku 5.5,
then Claude Opus 5.5 when needed. This app runs a JavaScript port of that engine through Forge LLMs. The port is
parity-tested against the original: on shared fixtures, its tools, checks and verdict logic give the same results
(`test/engine-parity.test.js`). Each test set was held out, and the dev/test split was frozen before the first live
run.

| Held-out test set | Sherlog: the true cause ranked first | For comparison |
|---|---:|---|
| RCAEval RE2: 252 benchmark outages on three microservice systems | **92.5%** | Best of six published methods we re-ran on the same cases (CIRCA on 168 of them): multi-source n-sigma 81.0%, then n-sigma 80.2%. Sherlog's own no-AI rule, same inputs: 82.9% |
| OPS-Lite: Kubernetes, 261 test cases | **84.3%** | Best published 35.0%. n-sigma on the same inputs: 45.7% |
| RCABench (FSE 2026): Kubernetes, 152 test cases | **79.6%** | Best published 37% in its paper (52.6% in a later re-run). n-sigma on the same inputs: 23.4% |
| A bank's production telemetry: 158 faults (DejaVu, FSE 2022) | **79.1%** | No-AI rule 65.8%. A random forest trained on the bank's own labelled faults: 84% |
| An ISP's production telemetry: 78 faults | **70.5%** | No-AI rule 57.7% |

- **When it answers on its own, it is usually right.** On the 252 outages it answered 214, and 208 were right. It
  handed the other 38 to a person.

## From your monitoring, on metrics alone

The runs above read logs too (the RE2 runs made 639 log calls),
so the app's own path was measured on its own: all 252 RE2 outages, each served from a Prometheus-shaped store and
read by this app's JavaScript engine on Claude, with the call graph and without
([`eval/live.mjs`](../eval/live.mjs), records in [`eval/records/re2-app-path.jsonl`](../eval/records/re2-app-path.jsonl)).
**With the call graph Sherlog named the cause first in 88.1% (the no-AI rule 84.5%), and without it 85.3% (the rule
76.6%).** Case by case against the rule, 14 to 5 with the call graph (p = 0.064, so not shown beyond chance) and 29
to 7 without (p = 0.0003). What it changes most is how often a team is sent the wrong way. **Sherlog named a wrong
service on its own 6 times in 252 with the call graph, and 3 without; the rule, which always names one, was wrong
39 and 59 times.** The rest it was unsure of went to a person, with its first suspect. With the call graph it
answered 212 on its own and 206 were right (the rule was right on 199 of those 212); without, it answered 180 and
177 were right (the rule 169). Its suspects were right 267 times in 268 at "very likely" and 116 in 124 at
"likely", and a verdict from your monitoring quotes these numbers, not the ones from runs with logs.

## From your monitoring with Loki's logs

Settings can add Grafana Loki beside the store
([how to add it](SETUP.md#connect-your-monitoring)), so a run from your monitoring reads the services' warning and error lines too.
Measured on the same 252 with the call graph, each case's own log lines served by a fake Loki and read as the app
reads them ([`eval/live.mjs`](../eval/live.mjs) `--logs`, records in
[`eval/records/re2-app-path-logs.jsonl`](../eval/records/re2-app-path-logs.jsonl)): **Sherlog named the cause first in
89.7% (226 of 252), against the no-AI rule's 84.5%: right where the rule was wrong 16 times, and the reverse 3
(exact McNemar, p = 0.0044).** Against the same runs from metrics alone, logs made it right 4 more times and wrong
none (p = 0.125, so not shown beyond chance). It answered 213 on its own and 207 were right (the rule was right on
200 of those 213): a wrong service on its own 6 times in 252, the rule 39. Its suspects were right 156 times in 157
at "very likely", 51 in 56 at "likely" and 19 in 39 below; a verdict that read logs quotes the metrics-only numbers
above. Logs came back for 103 of the 252, and the runs cost a mean $0.038 each. Nothing decided without AI moves:
the no-AI rankings, the first look and "nothing stands out" read metrics only. Checked with no model too
([`test/eval-app-logs.test.js`](../test/eval-app-logs.test.js)): the app reads the engine's own log lines up to the
moment Claude's tools read to, so its logs tool answers as on the engine's documents.

**What a log line proves: a defect found and fixed in December 2026.** The verifier accepts a suspect when a call
cited for it shows it abnormal. A metric is judged against its healthy minutes; a logs call was not: any two warning
or error lines among a service's newest 12 showed it abnormal, whenever they were written. Measured on the 252
outages, with a logs call on every service: that showed a service that was no cause in 99 outages (189 services), by
the warnings it writes every day, and the true cause in 24. Now the lines must be written after the healthy minutes
and more often than twice the service's healthy rate: a service that is no cause in 20 outages (29 services, each
warning more than usual), the true cause in 7 of the 28 where it wrote any. So everyday warnings no longer stand in
for evidence, and a cause that only kept warning as it always does is not proven by its log. Every recorded run that
keeps its tool calls was replayed under the new rule, at no cost: the 252 behind the 92.5%, RE3's 81 and the
simulator's 1,100 give the same answers and hand-overs (35, 8 and 320 of their logs calls show less; 15 of the
simulator's later suspects are no longer accepted, none a first suspect). The 89.7% above was measured before the rule and its records keep no tool
calls, so it could not be replayed: the rule only withdraws log evidence, never adds any. Checked in
[`test/eval-app-logs.test.js`](../test/eval-app-logs.test.js) (`logsChange` in
[`eval/app-path.mjs`](../eval/app-path.mjs)).

## Read from Datadog

Every figure here was measured on the Prometheus path: the benchmark outages served from a Prometheus-shaped store,
or the engine of record's own documents. Settings can read Datadog instead ([how](SETUP.md#or-connect-datadog)), into
the same document: the same four signals of each service on the same 120 readings of 5 seconds, so the same engine,
checks and calibration apply. [`test/datadog.test.js`](../test/datadog.test.js) checks that the recorded team store's
numbers, sent in the answer shape Datadog's API documents, make exactly the engine of record's document. **No
Datadog-native benchmark was run:** no outage was read from a real Datadog account, and what "how sure" means was not
measured there. What differs, unmeasured:
- Datadog's points come every 10 to 15 s, and the 5-second readings between two of them are a straight line. A step
  between two points reads as a ramp over 2 or 3 readings, so the alarm can fire up to one point (10 to 15 s) away
  from where 5-second readings put it. Filled-in readings also vary less than measured ones, so a healthy baseline's
  spread is narrower and a change scores a higher z than the same change read every 5 s. A store's presets smooth
  more than this already (`rate()` over 4 minutes).
- The default queries read APM's trace metrics and the Agent's container check, not the HTTP server and process
  metrics of the benchmark systems. Latency is the mean by default, as it was measured.
- Sherlog reads no call graph from Datadog: without one typed in settings, the measured figure is 85.3%, not 88.1%.

## A failed run is not an answer

13 runs from metrics alone and 45 with logs failed with no answer: the call to
the strong model was lost with no status, and the run said "investigation failed". An earlier version of the README
counted such runs as misses, and so reported logs ahead of metrics alone on a 60-outage sample, 6 to 0; on the
outages both had answered, they were level. A failed run is now set aside in
[`re2-app-path-failed.jsonl`](../eval/records/re2-app-path-failed.jsonl) and
[`re2-app-path-logs-failed.jsonl`](../eval/records/re2-app-path-logs-failed.jsonl) and run again, and a test checks
that none is left in the records scored above.

## The design matters, not just the model

The same model, given a code sandbox and the same telemetry, scored
85.7% on the 252 outages. Case by case, Sherlog was right where that agent was wrong 22 times, and the reverse 5
times (p = 0.0015).

## Limits of the benchmark figures

- These are benchmark numbers, not numbers from your systems. **Was Sherlog right?** and the fix checks record how
  it does on yours, in the dashboard's **Accuracy here**.
- The app's own path ran its engine on Claude through Anthropic's API with the same models, as Forge LLMs cannot be
  called from outside Forge; the published app calls them through Forge.
- The OPS-Lite and RCABench rows ran the agent on a random part of each test set, because of a fixed budget.
- Published numbers were computed on other inputs, so they are quoted and not paired.
- On the bank's data, a random forest trained on its labelled faults does better (84% against 79.1%).

## When Sherlog answers, and when it hands over

Of the 38 hand-overs on the 252 outages, 37 came from the confidence
rule and 1 from the citation check. The citation check is a guard against invented evidence, not what usually
decides. What tells a cause from its victims is the blast-radius check (does the answer explain every abnormal
service through the call graph?) and, in drills and fix checks, the rollback. When Haiku's answer does not stand and
the call to Claude Opus is lost with no status (a dropped connection) through two retries with jitter, Haiku's verdict
goes to a person with its suspects and checked evidence, saying the stronger model could not be reached; only a run
with no verdict at all says "investigation failed".

**A higher bar after a wrong answer.** Once one of Sherlog's own answers on a site is judged wrong there, by the
team's word or by the fix check after their rollback, it names a cause on its own only when the model is at least
85% sure, until 3 of the answers it still gives there are judged right. An answer under that goes to a person with
its first suspect, and says why the bar is higher ([`src/careful.js`](../src/careful.js)); it is not sent to the
stronger model for a second try, so the figures below describe what ships. Investigating that incident again does
not clear it. Only runs from the team's own
monitoring or files count, and only they are held to it: never a demo, a drill or the sample outage. What that bar
does is measured on the recorded verdicts: on the 252 outages from metrics, Sherlog answered 212 on its own and 6 were wrong; the model was at least 85% sure of 163 of those, and 1 was wrong.
So the higher bar would have kept 5 of the 6 wrong answers from being given alone, and sent 49 more incidents to a
person, 44 of them with the right first suspect. With Loki's logs: 213 answered and 6 wrong, against 157 and 1.
The 85% is the band the panel already calls "very likely"; nothing was tuned to these figures, and no outage was
run again for them. Not measured: whether a wrong answer on a site predicts another on the same site, since no team
has run Sherlog long enough to tell. And a fix check that holds back after a real fix counts as a wrong answer
here, until the team says the answer was right.

## When there is nothing to find

Every case above is an outage whose cause is a service Sherlog can see. Two
controls ask what it does otherwise, on this app's own path from monitoring (four metrics, with the call graph). First
without AI, on all 252 ([`eval/controls-rule.mjs`](../eval/controls-rule.mjs), records in
[`eval/records/controls-no-fault.jsonl`](../eval/records/controls-no-fault.jsonl) and
[`controls-root-hidden.jsonl`](../eval/records/controls-root-hidden.jsonl)).
- **No fault.** The 10 minutes ending a minute before each of the 252 RE2 faults was injected: the same systems under
  the same load, before anything was broken (healthy as far as the benchmark records; nothing else vouches for it).
  Sherlog's alarm fired on 194 of the 252 (77%): 52 of 84, 58 of 84 and 84 of 84 on the three systems, against all
  252 of the outages. In 185 of the 194 a single service set it off; the readings were CPU in 107, memory in 55,
  latency in 36 and error rate in 1 (a few windows had two). So a quiet window does not stop Sherlog: it investigates, and its no-AI first look names
  a top suspect, wrong by definition here. The blast-radius check objected in 76 of the 194: it asks which service
  explains the others, not whether anything is wrong at all.
- **Cause out of sight.** Each of the 252 outages with its cause (and the database the scorer counts as it) taken out
  of the monitoring and the call graph, as a failing dependency, DNS or a zone with no telemetry of its own would be.
  The alarm still fired on 240, and the no-AI rule named a wrong service on all 240; on 157 that service calls the
  hidden cause directly. The blast-radius check objected in 119 of the 240; in the rest the wrong service explained
  every abnormal service, so nothing warned. With the cause in view it objects to 32 of the rule's 39
  wrong answers, and to 87 of its 213 right ones.
- **What Claude does with them** ([`eval/controls.mjs`](../eval/controls.mjs), records in
  [`eval/records/controls-ai.jsonl`](../eval/records/controls-ai.jsonl): 60 quiet windows, the 60 outages that followed
  them with the cause hidden, and 30 of those outages investigated three times each, on this app's path).
  - **Badly, when there is nothing to find.** On the 46 quiet windows where the alarm fired, Claude named a service on
    its own 28 times and handed over 18. With the cause out of sight, on the 56 outages where the alarm fired, it
    named a (wrong) service on its own 27 times and handed over 29. 13 of each were said "very likely". So the
    calibration a verdict quotes holds for outages whose cause Sherlog can see, not for a quiet window or a cause
    outside its view; and an incident is opened by a person or an alert, not by Sherlog's alarm.
  - **The same answer every time.** Investigated 3 times each, 30 of 30 outages got the same answer (or hand-over)
    every time, and 30 the same first suspect (right in 27).

## Nothing stands out

A third outcome, off unless a Jira admin turns it on. Plain code on the telemetry alone,
before Claude is asked ([`src/nothing-stands-out.js`](../src/nothing-stands-out.js)): when the first look's strongest
reading is under 10 standard deviations above its healthy level, or under 30 with no service's latency or error rate
abnormal in the last minute read, the run ends as **Nothing stands out**. It names no root cause, says why, keeps
the first look and costs no model call; the resolve gate treats it as a hand-over, and a person can still click
**Investigate with Claude anyway**.
- **Chosen on design data, then checked once on held-out data**
  ([`eval/nothing-stands-out.mjs`](../eval/nothing-stands-out.mjs), records in
  [`eval/records/nothing-stands-out-*.jsonl`](../eval/records)). The signals and thresholds were picked, and rounded, on
  the 60 quiet windows and 60 hidden-cause outages Claude ran above and those 60 outages as the app's path ran them
  (the design data); then the rule was frozen and run once on the rest. No input from the verdict: on the design
  data, answering only at "very likely" would still have named 13 of the 28 services Claude named on quiet windows
  and 13 of the 27 with the cause out of sight, and lost 9 of the 50 right answers given alone.

  | Where the alarm fired, it said nothing stands out on | Design | Held out |
  |---|---:|---:|
  | Quiet windows | 39 of 46 | **134 of 148 (90.5%)** |
  | Outages with the cause out of sight | 21 of 56 | **63 of 184 (34.2%)** |
  | Real outages (wrongly) | 2 of 60 | **11 of 192 (5.7%)** |

- **What it would change in Claude's answers.** On the design quiet windows it stops 23 of the 28 services Claude
  named on its own (12 of the 13 said "very likely"); with the cause out of sight, 9 of 27 (4 of 13). On the app
  path's 60 benchmark outages it stops none of the 50 right answers given alone, only 2 hand-overs; without the call
  graph, 1 of the 2 wrong answers and none of the 43 right ones. Held out, the engine of record's runs with logs
  would lose 5 of their 157 right answers alone (5 of 208 on all 252), and on the 13 outages it stops the no-AI
  first look still shows the cause first in 5. Claude on this app's path on held-out cases is not measured yet:
  [`eval/nothing-stands-out-ai.mjs`](../eval/nothing-stands-out-ai.mjs) would run it, and plans about $9.78 at what the
  design runs cost.
- **Why it is off: a start stated late.** RE2 states every outage's start exactly. Read with its start stated late,
  an outage is already in the 5 healthy minutes, and every reading looks weaker against them. Read 15 s late it
  stops 19 of the 252 outages, 30 s late 58, and 60 s late 188 of the 240 whose alarm still fired, 119 of them
  outages the no-AI first look still had right. An alert's start can trail an outage by that much, and the panel's "About 15
  minutes ago" is coarser still. So it is precise only where starts are exact, and the setting says so; when it
  stops a run, the panel and comment also say to investigate again with the time it started.
- **Limits.** Designed and checked on RE2 alone. On RE3's 81 outages (code-level faults, as the app reads them) it
  stops 14, with no truth in this repository to say how many were right; on the simulator's 176 outages, the
  demo store's shop, 3; on the demo store's outages and the sample, none. The held-out quiet windows' telemetry
  is not committed (its size): of these records, theirs are the only ones CI cannot recompute.

## A guard on "very likely": measured, and not shipped

Could a verdict be kept from saying "very likely" when no
service's latency or error rate is abnormal? Six variants, and the bar each had to pass, were written down before
any was measured ([`docs/very-likely-cap-protocol.md`](very-likely-cap-protocol.md)). Each reads latency and
error rate by the engine's own rules, with nothing tuned and no model call
([`eval/very-likely-cap.mjs`](../eval/very-likely-cap.mjs), records in
[`eval/records/very-likely-cap.jsonl`](../eval/records/very-likely-cap.jsonl)). None passed, so none ships.

| If no service's latency or error rate is abnormal… | Quiet windows | Cause out of sight | Real outages, design | Real outages, held out |
|---|---:|---:|---:|---:|
| in the last minute read: "likely" at most | 12 of 13 | 3 of 13 | 4 of 105 | **10 of 123 (8.1%)** |
| in the window Claude read: "likely" at most | 12 of 13 | 2 of 13 | 16 of 105 | 18 of 123 |
| at an entry point, in that window: "likely" at most | 13 of 13 | 10 of 13 | 62 of 105 | 106 of 123 |
| in the service named, in that window: "likely" at most | 10 of 13 | 1 of 13 | 19 of 105 | 33 of 123 |
| in the last minute read: hand over | 22 of 28 | 5 of 27 | 6 of 143 | 12 of 157 |
| in the window Claude read: hand over | 23 of 28 | 3 of 27 | 18 of 143 | 19 of 157 |

- **What it counts.** "Likely" at most: of the services Claude named on its own at "very likely" (each wrong, on a
  quiet window or with the cause out of sight), and of its right answers given alone at "very likely" on real
  outages, how many it would have said "likely". Hand over: the same, of every service named and every right answer
  given alone. Design: the 60 cases Claude ran on this app's path, the outages counted over metrics with the
  call graph, without it, and with Loki's logs. Held out: the other 192 outages, with the engine of record's
  verdicts, as the protocol fixed when Claude had not run this app's path on them. The design column counts the
  13 runs that had failed with no answer as they ran again ([above](#a-failed-run-is-not-an-answer)).
- **The bar.** "Likely" at most had to change at least 7 of the 13 on quiet windows and at most 5% of the right
  answers in each real-outage column; a hand-over, at least 14 of the 28 and at most 2%.
- **The closest, and why it failed.** The last minute read is the reading "nothing stands out" uses. It shows no
  latency or error rate abnormal on most quiet windows (37 of the 46 where the alarm fired, 122 of the 148 held
  out), and on 15 of the 252 outages, 14 of them disk or socket faults, where Claude was mostly right and sure. That
  cost failed it, on the held-out outages alone. Applied, it would have kept the bands a verdict quotes in order
  (from metrics alone, "very likely" right 66 times in 67, "likely" 27 in 30).
- So a verdict on a quiet window can still say "very likely". What stands against that is still "nothing stands
  out", off unless an admin turns it on, that an incident is opened by a person or an alert, not by Sherlog's
  alarm, and that the verdict now says it is outside its record (next).

## Outside the measured record: said, not hidden

In place of a guard, a verdict whose run read no service's
latency or error rate abnormal in its last minute (the reading above, which the app computes as the run reads the
telemetry, with the function "nothing stands out" uses in [`src/nothing-stands-out.js`](../src/nothing-stands-out.js))
does not quote what "how sure" has meant. Its answer and any hand-over stay as they are; "likely" and "very likely",
which would claim that record, read "not measured here" instead ("unsure" stays). Under the lozenge in the panel, in the internal comment, in
Rovo's answer and in the rollback request it says instead: "No service's latency or error rate was abnormal in the
last minute read. Sherlog's measured record covers outages that show there; on quiet windows like this it named a
service on its own 22 times in 37. Check before acting." The side glance says "Outside Sherlog's measured record:
check before acting." Measured with no model call on the records above ([`eval/score.mjs`](../eval/score.mjs)
`outsideFigures`), it shows on **15 of the 252 benchmark outages (14 of them right answers given alone, none wrong and
1 handed over)**, the same whether read from metrics with the call graph, without it or with Loki's logs; and on
**22 of the 28 wrong names on quiet windows** (12 of the 13 said "very likely"), and on 5 of the 27 with the cause
out of sight. So it asks a person to check 14 right answers in 252, and flags most of the services Claude named on
quiet windows.

## Does "the fix is verified" mean it?

It is the claim that lets the resolve gate pass, so the error that matters is
a false clear: saying the outage stopped when it had not. [`eval/fixcheck.mjs`](../eval/fixcheck.mjs) runs this app's own
fix check (plain code, no AI) on recorded windows where the outage had stopped and where it had not, read from a store
as the app reads your monitoring (records in [`eval/records/fixcheck-re2.jsonl`](../eval/records/fixcheck-re2.jsonl),
[`fixcheck-lab.jsonl`](../eval/records/fixcheck-lab.jsonl) and [`fixcheck-demo.jsonl`](../eval/records/fixcheck-demo.jsonl)).

| Windows | The outage had not stopped: said stopped (false clears) | It had stopped: said not stopped (false alarms) |
|---|---:|---:|
| RCAEval RE2, real recordings, nothing fixed: each outage 3 minutes on | **0 of 241** | none recorded |
| A real running system: real rollbacks of a wrong service, and of the culprit | **0 of 10** | 11 of 29 |
| Sherlog's demo store, simulated: each outage rolled back at each service | 0 of 40 | 0 of 4 |

- **RE2** has no recovery to check: its recordings end 12 minutes after each fault began, and no fault that clearly
  showed ended before that. So each of the 252 outages was checked again on the 10 minutes ending 3 minutes after
  its own, with nothing fixed. The fault's own reading (the cause's CPU, memory, disk, sockets or latency) was
  still on in 241 of the 252; in 9 it was not 3 standard deviations up in the minute judged, and 2 recordings ended
  early, so those 11 are left out. It said stopped on 0 of the 241, and in 241 the cause's own readings were among
  those still abnormal.
- **A real running system:** the engine of record's lab, eight services as separate processes under steady load, 30
  outages, and every service a method named first rolled back for real, the culprit last, then judged on the
  10 minutes ending 2 minutes later. 10 rollbacks of a wrong service: it said stopped 0 times. 29 rollbacks of the
  culprit: it said stopped on 18. It said not stopped after 9 of the 9 in hard outages, where a decoy (a batch job
  or a cache warm-up in another service) was still running: the decoy's CPU or memory alone held it back. And after 2
  of the 20 in normal outages, held back only by CPU or memory: another service's memory in one, every service's CPU
  in the other.
- **So it errs one way.** It judges every reading, not only the culprit's, and anything still abnormal holds it back.
  In these windows it never said stopped when the outage had not: 0 of the 251 real windows where it had not stopped
  (at most 1.2% at 95% confidence, if they were independent). It did say not stopped after 11 of 29 real fixes.
  Then a person signs off with **Resolve without the fix check** and a reason.
- **Where it can err the other way: a start stated late.** Every window above states its start exactly. The check
  judges "back to normal" by the incident's own first 5 minutes, so when the outage was already under way in them (an
  alert that trails it, an incident filed late), a reading that was bad then counts as normal. In a constructed case
  (payment failing 12% of its requests from 2 minutes before the stated start, then its caller restarted) it says
  stopped with payment still failing. Telling this from the telemetry was measured and not shipped
  ([`eval/late-start.mjs`](../eval/late-start.mjs)): a guard on a latency or error rate that steps up inside the
  healthy minutes flags that case and none of the simulator's 176 outages, but also 22 of RE2's 252 and 13 of RE3's
  81, whose starts are exact. So it would hold back fix checks that are right. The panel says where the start came
  from: when the outage began earlier, investigate again with the time it started.
- **A third answer: "the outage's symptoms stopped".** When the check does not say stopped, it says this instead if
  the incident's own last minute had a latency or error rate abnormal, the service rolled back is back to normal,
  and every reading still abnormal is the CPU or memory of another service that reports its latency or error rate
  and had neither abnormal in the incident's last minute (a batch job or a cache warm-up that slows nobody down). For
  example: "After the team rolled back payment, the outage's symptoms stopped and payment is back to normal: no
  latency or error rate is abnormal. Still abnormal elsewhere: cache memory. Check those before resolving." It is
  never a verified fix: the resolve gate still waits, and the dashboard counts it apart from the fixes verified.
  - After a real fix: it now says the symptoms stopped after 8 of the 11 where it said not stopped, each a hard
    outage whose decoy was still running, and names the decoy's readings. The 18 it said stopped are unchanged. The
    other 3 stay not stopped: in 1 the rolled-back service's own CPU was still up (every service's CPU, above), and
    in 2 the incident's last minute showed no latency or error rise, so there were no symptoms to stop.
  - Wrongly: after **0 of the 10** real wrong rollbacks, and on **0 of the 241** RE2 windows, whichever service had
    been rolled back (each was checked with a service whose readings were all back to normal, the case most in its
    favour). 2 of those 10 rollbacks and 17 of those 241 windows had only CPU or memory still abnormal: the culprit's
    CPU or memory fault left running after a decoy was rolled back, or an RE2 fault still showing in CPU or memory
    alone. It said not stopped on all 19, because the incident showed no latency or error rise, or a service still
    abnormal had its own latency or errors up in the incident, or reports neither.
  - The rule was set with these records in view, not held out. The engine of record's own rollback check forgives
    any CPU or memory still up once latency and errors end; this one asks more, for windows like those 19.
- **What fixed will look like, written before the rollback.** When a rollback is requested, Sherlog writes down the
  readings abnormal then (the most abnormal, at most 8), each with where it is, where it was when healthy and the
  limit it must come back under: the fix check's own, 3 standard deviations above the healthy minutes. The list goes
  into the rollback request, for the person who approves it, and into the signed record, so it cannot be moved once
  the result is known; the panel and the fix check call it signed only once that record entry is written, and name
  the entry. The fix check then says how many came back, with each number against its limit. It changes no
  verdict: the check still judges every reading, written down or not. Scored on the same windows
  ([`eval/expected.mjs`](../eval/expected.mjs), checked in [`test/eval-expected.test.js`](../test/eval-expected.test.js)):
  after the 29 real rollbacks of the culprit, every reading written down came back in 19 (84 of 101 readings); after
  the 10 of a wrong service, in none (11 of 51 readings, and no reading at all in 6). On RE2 with nothing fixed, every
  one came back in 0 of the 241 outages whose fault was still on, and in 3 of the other 11, whose fault had faded: the
  check cleared none of them, held by readings that were not on the list. In the demo store's replay: 4 of 4, and 0
  of 40. After 10 of the 29 real fixes some reading written down stayed up: in 9 only the CPU or memory of the decoy
  the lab had planted on another service, which no rollback of the culprit removes; in 1 the CPU of five services, the
  culprit's among them. And 61 of the 252 lists held 8 readings, so more may have been abnormal than were written.
- **When it says not stopped: what the rollback showed.** A rollback that did not stop the outage is an experiment
  with a result, and plain code reads it (no AI, never a second verdict) from what is still abnormal against the
  incident's healthy baseline. If the service rolled back reads normal now, the cause is elsewhere or it was only part
  of it, and the service to look at next is the one still abnormal that accounts for the most of the others (itself,
  and its callers when its own latency or error rate is up). If it is still abnormal, only a service it calls, itself
  slow or failing, can be behind it; when there is none it names nobody and says to check that the rollback took
  effect. For example: "What the rollback showed: checkout is still abnormal, and so is email, which it calls:
  checkout's trouble may come from email. Look next at email: it accounts for 2 of the 2 services still abnormal."
  Measured in [`eval/look-next.mjs`](../eval/look-next.mjs), on the windows above:
  - A real running system: after the 10 real rollbacks of a wrong service, it pointed at the culprit in 10 of 10.
  - The demo store, simulated: at the root in 40 of 40.
  - RE2, where nothing was fixed: the first suspect of this app's recorded run is taken as rolled back, and the
    readings 3 minutes on are read. On the 6 outages where the run had named a wrong root cause, the only ones whose
    rollback a team could have asked for, it pointed at the true cause in 6 of 6. Over all 29 wrong first suspects,
    hand-overs included: the true cause in 15, another service in 9, nobody in 5.
  - What it costs, when the cause itself was rolled back and readings stayed abnormal. In the lab, after 2 of the 11
    real fixes the check did not clear, it named the service whose memory was still up, though the outage had
    stopped. On RE2, where nothing was fixed (as after a rollback that did not take effect), it named another service
    after 11 of the 206 root causes named rightly (18 of all 222 right first suspects). So it says "look next at",
    never "the cause is".
  - The rule was written before it was run on these records, and no figure moved it. Real rollbacks of a wrong
    service are recorded only in the lab: these 10, and the 30 chains below.
- **The next rollback, one click.** After a fix check that says where to look next, the panel's next step is a
  rollback request for that service: at most three requests an incident, never twice for one service. The rollback
  before it stays on the incident, in the review and in the signed record, with what its fix check showed. What fixed
  will look like is written once, before the first rollback, and every later check is scored against it. When the
  rollback that stops the outage is not of the service Sherlog named, Sherlog says so of itself: that fix check counts
  its answer as wrong, in the panel, the review and **Accuracy here**. On the demo store, simulated: after each of the
  40 wrong rollbacks, the rollback of the service it pointed at then stopped the outage in 40 of 40, which holds by
  construction once it points at the root. On a real running system the chain is on record in the lab's 10 outages
  where a wrong service was rolled back first: the check pointed at the culprit in 10 of 10, and in 9 the culprit was
  then rolled back for real (one recording ends before it). After those 9 the check said verified in 2; in 5 it said
  the symptoms had stopped, with only the memory or CPU of the lab's decoy still up; in 2 it said neither (the decoy's
  memory in one, every service's CPU in the other). The lab made those rollbacks in its own fixed order, the culprit
  last: no click in the app chose them, and 10 outages are few.
- **The chain on a real running system, each next rollback chosen by this app's own check.** The lab then ran 30
  new outages (20 plain, 10 hard with a decoy, on another seed than its first 30) on its eight real services under
  load. In each, a wrong service was rolled back first, for real, by rule: the service that looked worst after the
  culprit, which was the decoy in 4 of the 10 hard ones. After every rollback this app's fix check, plain code, read
  the 10 minutes ending 2 minutes later, and the service it named was rolled back for real, at most three rollbacks
  an outage ([`eval/chain-step.mjs`](../eval/chain-step.mjs) is the step; the engine's `testbed/chain.py` holds the
  protocol, fixed before the first outage ran). Counted by [`eval/chain-lab.mjs`](../eval/chain-lab.mjs), which runs
  every check again on the kept recording: the same in 30 of 30.
  - After the wrong rollback the check said the outage was still going in 30 of 30 and named the culprit in 30 of
    30, so the culprit was the second rollback in 30 of 30.
  - After the culprit's rollback it said stopped in 22; in 6, all hard, it said the symptoms had stopped, with only
    the decoy's CPU or memory still up; in 2 it said neither.
  - Those 2 are the cost. Two minutes after the culprit's rollback, latency still read abnormal in two or three
    other services (in one of the 2, in the culprit too); the check named one of them, that service was rolled back
    as well, and after this third rollback the check said stopped. The check cannot tell a recovery under way from an
    outage going on, and the rollback the app would credit there is not the one that fixed it.
  - Not counted, and kept beside them: 17 runs of these same outages. 11 were made while the laptop that runs the
    lab was also running this repository's tests, and 6 across that laptop's sleep; each was set aside by when it
    ran, not by how it ended, and run again. In those 17 the check named the culprit after the wrong rollback in 17
    of 17; after the culprit's rollback it said stopped in 11, symptoms stopped in 4, neither in 2. The first rule
    was written after 10 of its 11 endings had been seen; the second after all 6, each of which had ended well.
  - The same outage did not always end the same way. 3 of the 4 runs that ended in neither have another run of the
    same outage, counted or set aside, and every one of those ended in stopped or symptoms stopped: that ending
    comes with the run, not with the outage's plan.
- **Limits.** Real wrong rollbacks come only from the lab, one system of eight services: the 10 above and these
  chains. Real recoveries too. No source has traffic dropping without a fix (all ran steady load), so an outage that
  only seems to stop because load fell is not measured. On the demo store a wrong rollback leaves the outage exactly
  as it was, so its 0 of 40 holds by construction.

## Check every number here, in this repository, with no API key

- [`eval/records/`](../eval/records) holds every case behind the table: the true cause, what each method named first,
  and for Sherlog's runs on the 252 outages the verdict and every tool call (no telemetry).
- `node eval/score.mjs` recomputes the table. CI fails if a figure in the README or these docs drifts from those records
  ([`test/readme-figures.test.js`](../test/readme-figures.test.js)), or if the "how sure" wording on verdicts does.
- [`test/eval-replay.test.js`](../test/eval-replay.test.js) replays recorded runs through this app's own JavaScript
  engine: the same telemetry, tool calls and suspects must give the same alarm, answer or hand-over and blast radius.
  CI replays all 252, one named test each (their telemetry is in [`eval/fixtures/`](../eval/fixtures)).
- Scoring follows each benchmark's own evaluator (RCAEval folds `user-db` into `user`, for example). The protocols,
  data sources and the published baselines' runs are in Sherlog's engine repository.
