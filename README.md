# Sherlog for Jira

**Verified root causes for incidents, inside Jira. Sherlog names the service that broke, checks its evidence in code,
explains why not the others, and checks your fix after the rollback.**

**[Install on your site (Jira, and Confluence for reviews)](https://developer.atlassian.com/console/install/27e5047a-9679-46af-8c99-575af9dc9a53?signature=AYABeMI7dhTk%2B33pzMzLSfL4gv0AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBYNjxjz%2BekxnkpX3xf2FmsQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDDNOPHyj4Ve6KCEKRAIBEIA7lFWUIcRl3KskQuA0E0LhO0zDTmyOIWFrfqkNBpSOrobNtEy0ClQdVdtWP4C5mk%2FoJ3BNyORHperRaeMAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGL5zfBJEasHA8ZDT4dMHfbAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMjTRINQzdNGEmXg0vAgEQgDv0sGsu1oTQN2cUCxKlqu7%2FZ7Ia%2FfyapMFNYyxfK8Pe1NCeZaacOK%2BlHoxXDHuKRz%2FDcDIZB%2BkkCWPmmgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAaKHqTerC1qBxH6Q2MnAmsUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxbQ%2FD6bfbzUXfMU3gCARCAO4BJP29Z9TLeKVL3Luza0CWeYHN58%2FTe5dEGToSwFMuYVRJ%2FLBsNkwjGDFwC8wBTw1%2FnOzDhJR51%2FAa%2BAgAAAAAMAAAQAAAAAAAAAAAAAAAAAN6E4Gu7LkK2uFiYL87Njvf%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKoNtTCVK%2FCQynKKUcTtcEdy6RDYYZmz8Owjb5eDMpaIxArnkjJo5IyqN2%2FwvhZX4Vr47AjlyNgUNeJPxTvfrweaUg%3D&product=jira&product=confluence)**

| At a glance | |
|---|---|
| **What it does** | When an Incident is opened in Jira, it names the service that broke, with every cited tool call checked in plain code (or hands the incident to a person), then files the rollback request and checks the fix. |
| **Who pays, and why** | The platform or SRE lead who owns the incident process, from the Jira apps budget: the verdict, rollback, fix check and review become Jira and Confluence records, no new vendor holds the telemetry, and an investigation's model calls cost a mean $0.032. |
| **What is measured** | On 252 held-out benchmark outages (faults injected into running microservice systems), the true cause first in 92.5% with logs; as this app reads your monitoring, 88.1% from metrics alone with the call graph and 89.7% with Loki's logs, against 84.5% for a no-AI rule. From metrics alone it named a wrong service on its own 6 times in 252, the rule 39. CI recomputes every figure from the committed records. |

An outage starts and an Incident is opened in Jira. Before anyone opens it, Sherlog reads the team's monitoring, and
a Claude agent investigates with read-only tools. The agent must cite the tool calls behind every suspect, and plain
code checks each citation. Sherlog names a root cause only when the model is at least 80% sure of its first suspect
and every tool call cited for it really showed it abnormal; otherwise it hands the incident to a person, with its
first suspect. It names the deploy to roll back when your store shows one, and the production deploy and its pull
request when your code tool sends deployments to Jira. When the rollback request is marked done,
Sherlog reads the monitoring again by itself and says whether the outage stopped.

Investigations of the team's own data run **inside Atlassian, on Atlassian-hosted Claude (Forge LLMs)**.

<p align="center"><img src="docs/screenshots/verdict.png" width="640" alt="The Sherlog panel on a demo incident: Root cause: checkout, deployed 4 minutes before the outage began; a Likely lozenge and one button, Request a rollback; what that step does; Evidence checked by code and Explains the only abnormal service; the deploy line with its ReplicaSet; How sure, and from what; Skip to the post-incident review and Resolve without the fix check; Seen before: checkout, 1 earlier incident, INC-4, Fix did not clear it; tabs Why, Ruled out (1), Evidence (10) and Drafts"></p>
<p align="center"><sub>The published app on a Jira site: a demo incident from the demo store (checkout leaking memory), with an earlier incident on the same site that had the same root cause</sub></p>

**Contents:** [For judges](#for-judges-5-minutes-no-outage-of-your-own-needed) ·
[The incident loop](#the-incident-loop) · [Who it is for](#who-it-is-for-and-what-it-costs) · [How accurate is it](#how-accurate-is-it) ·
[Where your data goes](#where-your-data-goes) · [How it is built](#how-it-is-built) · [Modules](#modules) · [Connect your monitoring](#connect-your-monitoring) ·
[Forge-only edition](#forge-only-edition-runs-on-atlassian) · [Tests and CI](#tests-and-ci) · [Develop](#develop)

## For judges: 5 minutes, no outage of your own needed

| Do | You should see |
|---|---|
| 1. Install from the link above on any Jira site. Add Confluence if you want the review in step 6. | **Sherlog** in Jira's **Apps** menu. |
| 2. Open **Apps → Sherlog**, pick a project and click **Create a demo incident**. Sherlog files a practice incident as you (labelled `sherlog-demo`) and investigates it from its demo shop's monitoring: no admin setup, and nothing of yours is touched. | **Created INC-n**: "Sherlog is investigating it from its demo store; the verdict is there in about a minute", with a link, **Open INC-n**. |
| 3. Open it, and its **Sherlog** panel, after about a minute. | The verdict first: **Root cause: checkout, deployed 4 minutes before the outage began** (the service changes with the hour), a lozenge such as **Very likely**, and one blue button, **Request a rollback**. Under it, what that request does, the checks it passed, such as ✓ Evidence checked by code, and the deploy with its ReplicaSet. The side column's glance says the root cause too. |
| 4. Click **Show how sure, and from what**. | What that lozenge has meant, such as "Very likely: when Sherlog was this sure, it was right 267 times in 268 (real outages, read from metrics alone)", and what ran: "Sherlog investigation of the demo shop's outage. Investigated by itself when the incident was created, from Sherlog's demo store." Below are the tabs **Why** (with a chart of the cause's worst reading), **Ruled out**, **Evidence** and **Drafts**. |
| 5. Click **Request a rollback**, then **Verify the fix**. | "Rollback requested: INC-m, linked to this incident", and the button becomes **Verify the fix**. Then **The fix is verified**: "Demo store: Sherlog replayed the outage with checkout rolled back, and it stopped. On your own store, this check reads the store again after your rollback." |
| 6. Pick a **Confluence space** and click **Write the review**. | **Open the post-incident review in Confluence**: the review, written from the investigation and linked from the incident. |
| 7. Open any other work item, a Story or a Task (demos never run on a real incident, so its record stays clean). In its **Sherlog** panel click **Try Sherlog on a demo (no outage of your own needed)**, then **Investigate a sample outage (about a minute)**. | Start > Investigate > Verdict, with the **First look, by plain rules: no AI yet** while Claude works. Then the verdict on a recorded outage of an online shop, investigated inside Atlassian and also added as an internal comment: the root cause and how sure, the tool calls it cited, why not each other suspect, drafts of a ticket note and a customer update, and **Was Sherlog right?** |
| 8. Pick a service and a fault and click **Break it for real**, or **Summon Moriarty** to let a second AI choose the fault and plant a decoy to fool Sherlog. | Start > Break and record > Investigate > Roll back for real > Verdict, in about two minutes: Sherlog's lab breaks its own real eight-service system in a cloud sandbox, and Sherlog rolls its answer back on the running system. The verdict says **✓ Rollback stopped the outage** or **✗ Rollback did not stop the outage**. |
| 9. In Rovo, start a new chat, pick the **Sherlog** agent and ask "What caused this incident?", "Why not cart?" or "Investigate the sample outage". | Answers from Sherlog's stored runs. |
| 10. Go back to **Apps → Sherlog**. | How Sherlog has done on the site, in four tiles: **Accuracy here** (right of the verdicts judged by the team's word, a fix check or a lab rollback; under 10 judged it says too few to say yet, from 10 on it gives a Wilson 95% interval), **Incident to verdict** (the median from the incident's creation in Jira, and the slowest), **Handed to a person** and **Fixes verified** (with the rollbacks requested). Then the services named as root cause more than once, and every run on the site, one row each, each cell in words: what ran, the verdict, the proof or why there is none yet (**No rollback yet**, **Handed to a person**), the team's word (**Not judged yet**), the review. |
| 11. The same loop on any new incident (needs a Jira admin): open **Apps → Sherlog settings**, click **Use the demo store**, then **Save**, and create a work item of type Incident, or label one `incident`. | Sherlog investigates it by itself. **Request a rollback** files a linked Change; then **Verify the fix**, or move the Change to Done and Sherlog checks by itself within a few minutes. |

<table>
<tr>
<td width="50%"><img src="docs/screenshots/demo.png" alt="Try Sherlog on a demo: investigate a sample outage, or break Sherlog's real eight-service system (service payments, fault errors) with Break it for real or Summon Moriarty"></td>
<td width="50%"><img src="docs/screenshots/rovo.png" alt="Rovo chat with the Sherlog agent on the published app: root cause checkout, memory rising from about 259 MB to 507 MB since 10 seconds before the incident, a deploy of checkout 4 minutes before the outage began, and under Verification: on the demo store, Sherlog replayed the outage with checkout rolled back, and the outage stopped"></td>
</tr>
<tr>
<td align="center"><sub>Demos run on Sherlog's own systems, not yours</sub></td>
<td align="center"><sub>Rovo answers only from Sherlog's stored runs</sub></td>
</tr>
</table>

## The incident loop

| Step | What Sherlog does | Where you see it |
|---|---|---|
| 1. An incident is opened | Starts by itself when the work type is Incident or the label is `incident`, from your store's earliest firing alert (or the creation time when none fires, and it says which). Or click **Investigate from monitoring** and say when it started | Issue panel |
| 2. Investigation | Reads 10 minutes of the team's Prometheus-compatible store: 5 healthy minutes and 5 after the start. A first look by plain rules, with no AI, shows at once: the top 3 suspects and each one's worst reading. Claude Haiku 5.5 answers first. Claude Opus 5.5 takes over when Haiku's answer does not pass the checks | Panel progress |
| 3. Verdict | The root cause and how sure. The cited tool calls, each checked in plain code. Why not each other suspect, and whether Claude agreed with the first look or overruled it. A chart of the root cause's worst reading. Which deploy to roll back, when your store has kube-state-metrics: the named service's new ReplicaSet from the 30 minutes before the outage began, or that there was none. Where Bitbucket, GitHub or GitLab is connected to Jira and sends deployments to it, also the production deploy of the root cause from those 30 minutes and its pull request, from Atlassian's Teamwork Graph, each linked: "Deployed with PR #128 "Raise the pool size" (acme/payment, Ana Lee, deployed 7 minutes before the outage began), in Deploy to production #212 for DEV-41" ([how it is matched](#teamwork-graph-the-deploy-and-pull-request)). Drafts of a ticket note and a customer update | Panel (the Teamwork Graph line as the person looking sees it), an internal comment (never shown to JSM customers), Rovo |
| Seen before | Earlier incidents on this site whose root cause was the same service, those with the same abnormal reading first, each with when, whether its fix was verified and its review. Only incidents you can see in Jira, and in the review by key only. Demo incidents are compared only with each other | Panel, under the verdict; the review; Rovo |
| 4. The team's word | **Was Sherlog right?** Yes, or no and the real cause. Asked for uploads and the sample, whose truth Sherlog cannot know by itself | Panel, dashboard, review |
| 5. Rollback request | Files a Change, or a Task where the project has no Change type, linked to the incident with the evidence. It names the deploy: when it went out, how long before the outage, its ReplicaSet and namespace, and the pull request and deploy Teamwork Graph shows the person filing it, linked. Sherlog changes nothing in your systems | A new linked work item |
| 6. Fix check | Runs by itself when the rollback request is moved to a done status (not declined or cancelled), or when someone clicks **Verify the fix**. It reads the monitoring again, compares the last minute with the incident's healthy baseline and says whether the outage stopped. On your own store the chart gains a second line: the same reading after the rollback | Panel, incident and Change comments, dashboard |
| 7. Review | A post-incident review in the Confluence space you pick | A Confluence page linked from the issue |

<table>
<tr>
<td width="50%"><img src="docs/screenshots/fix-verified.png" alt="The panel after the rollback request INC-9: the next step is Write the review, its button under the Confluence space picker; Evidence checked by code, Explains the only abnormal service, Fix verified; The fix is verified, Sherlog replayed the outage with checkout rolled back and it stopped"></td>
<td width="50%"><img src="docs/screenshots/confluence-review.png" alt="The post-incident review Sherlog wrote in Confluence for INC-2: summary, root cause and evidence"></td>
</tr>
<tr>
<td align="center"><sub>Rollback requested, fix verified: the one button moves on to the review</sub></td>
<td align="center"><sub>The post-incident review, written from the investigation</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/verdict-why.png" alt="The Why tab: why checkout, a chart of checkout memory over the 10 minutes Sherlog read with the point just after the alarm marked, and a caption that agrees with it: about 260 MB when healthy, 507 MB just after the alarm, about 1870 MB by the end"></td>
<td width="50%"><img src="docs/screenshots/evidence.png" alt="The Evidence tab: the nine read-only calls Sherlog made, what each read and showed, and the two that plain code checked for frontend"></td>
</tr>
<tr>
<td align="center"><sub>Why: the root cause's worst reading, and whether Claude agreed with the no-AI first look</sub></td>
<td align="center"><sub>Evidence: every read-only call, and which ones the code check accepted</sub></td>
</tr>
</table>

<p align="center"><img src="docs/screenshots/incident.png" width="760" alt="The incident page: the Sherlog panel with the review step and the verified fix, and in the side column the Sherlog glance in a neutral lozenge: Root cause: checkout, likely, evidence checked by code, and the demo fix check: Sherlog replayed the outage with checkout rolled back and it stopped; on your own store the check reads the store again after your rollback"></p>
<p align="center"><sub>The whole incident at a glance: the panel, and Sherlog's glance in the side column</sub></p>

<p align="center"><img src="docs/screenshots/dashboard.png" width="760" alt="Apps then Sherlog on the published app: four tiles, accuracy here, incident to verdict, handed to a person and fixes verified, each a figure and what it is out of in words, the services named more than once, a line on the practice runs, then one row per incident whose cells say why there is no proof, word from the team or review yet"></p>
<p align="center"><sub>Apps → Sherlog: how Sherlog has done on the site, then every run, each cell in words</sub></p>

## Who it is for, and what it costs

- **The problem.** In PagerDuty's 2024 survey of 500 IT leaders, a customer-facing incident cost an estimated $4,537 a
  minute and took 175 minutes on average to resolve
  ([PagerDuty](https://www.pagerduty.com/newsroom/study-cost-of-incidents/)). In New Relic's 2025 survey of 1,700
  teams, a high-impact outage cost a median $2 million an hour
  ([New Relic](https://newrelic.com/press-release/20250917)). Both are vendors' surveys of self-reported estimates.
- **Who uses it.** Teams that run incidents in Jira (an Incident work type, Jira Service Management, or a label) and
  keep metrics in a Prometheus-compatible store: Prometheus, Grafana Cloud or Mimir, VictoriaMetrics. The on-call
  engineer gets a first look in seconds and a checked answer in about a minute. The incident commander gets the
  rollback request, the fix check and the review without leaving Jira.
- **Who pays.** The platform or SRE lead who owns the incident process, from the Jira apps budget, not a new
  observability contract.
- **Why in Jira.** Monitoring vendors put root-cause analysis next to their own data. Sherlog puts it where the
  incident is run: the verdict, the rollback Change, the fix check and the review are Jira and Confluence records. It
  reads whichever Prometheus-compatible store the team already has, from Atlassian's servers, so no new vendor holds
  the telemetry.
- **What one investigation costs.** On the 252 RE2 outages, at the models' list prices: a median $0.0024 and a mean
  $0.032. One in ten cost more than $0.13, when Claude Opus took over, and the most was $0.24 (`cost_usd` in
  [`eval/records/re2-sherlog.jsonl`](eval/records/re2-sherlog.jsonl)). In the app the models are Atlassian-hosted
  and billed to the app's developer. Each site is capped at 20 investigations an hour and 100 a day, so a site's
  worst month is bounded.
- **Proposed price.** Free for up to 10 users, then $3 per user a month on the Atlassian Marketplace: a 50-person
  engineering team pays $150 a month, less than one minute of the downtime cost estimated above. At the mean cost, 100
  investigations a month use $3.18 of model calls.

## How accurate is it

These numbers were measured with Sherlog's engine of record (Python), on the same two models: Claude Haiku 5.5,
then Claude Opus 5.5 when needed. This app runs a JavaScript port of that engine through Forge LLMs. The port is
parity-tested against the original: on shared fixtures, its tools, checks and verdict logic give the same results
(`test/engine-parity.test.js`). Each test set was held out, and the dev/test split was frozen before the first live
run.

| Held-out test set | Sherlog: the true cause ranked first | For comparison |
|---|---:|---|
| RCAEval RE2: 252 real outages on three microservice systems | **92.5%** | Best of six published methods we re-ran on the same cases (CIRCA on 168 of them): multi-source n-sigma 81.0%, then n-sigma 80.2%. Sherlog's own no-AI rule, same inputs: 82.9% |
| OPS-Lite: Kubernetes, 261 test cases | **84.3%** | Best published 35.0%. n-sigma on the same inputs: 45.7% |
| RCABench (FSE 2026): Kubernetes, 152 test cases | **79.6%** | Best published 37% in its paper (52.6% in a later re-run). n-sigma on the same inputs: 23.4% |
| A bank's production telemetry: 158 faults (DejaVu, FSE 2022) | **79.1%** | No-AI rule 65.8%. A random forest trained on the bank's own labelled faults: 84% |
| An ISP's production telemetry: 78 faults | **70.5%** | No-AI rule 57.7% |

- **When it answers on its own, it is usually right.** On the 252 outages it answered 214, and 208 were right. It
  handed the other 38 to a person.
- **From your monitoring, on metrics alone.** The runs above read logs too (the RE2 runs made 639 log calls),
  so the app's own path was measured on its own: all 252 RE2 outages, each served from a Prometheus-shaped store and
  read by this app's JavaScript engine on Claude, with the call graph and without
  ([`eval/live.mjs`](eval/live.mjs), records in [`eval/records/re2-app-path.jsonl`](eval/records/re2-app-path.jsonl)).
  **With the call graph Sherlog named the cause first in 88.1% (the no-AI rule 84.5%), and without it 85.3% (the rule
  76.6%).** Case by case against the rule, 14 to 5 with the call graph (p = 0.064, so not shown beyond chance) and 29
  to 7 without (p = 0.0003). What it changes most is how often a team is sent the wrong way. **Sherlog named a wrong
  service on its own 6 times in 252 with the call graph, and 3 without; the rule, which always names one, was wrong
  39 and 59 times.** The rest it was unsure of went to a person, with its first suspect. With the call graph it
  answered 212 on its own and 206 were right (the rule was right on 199 of those 212); without, it answered 180 and
  177 were right (the rule 169). Its suspects were right 267 times in 268 at "very likely" and 116 in 124 at
  "likely", and a verdict from your monitoring quotes these numbers, not the ones from runs with logs.
- **From your monitoring with Loki's logs.** Settings can add Grafana Loki beside the store
  ([below](#connect-your-monitoring)), so a run from your monitoring reads the services' warning and error lines too.
  Measured on the same 252 with the call graph, each case's own log lines served by a fake Loki and read as the app
  reads them ([`eval/live.mjs`](eval/live.mjs) `--logs`, records in
  [`eval/records/re2-app-path-logs.jsonl`](eval/records/re2-app-path-logs.jsonl)): **Sherlog named the cause first in
  89.7% (226 of 252), against the no-AI rule's 84.5%: right where the rule was wrong 16 times, and the reverse 3
  (exact McNemar, p = 0.0044).** Against the same runs from metrics alone, logs made it right 4 more times and wrong
  none (p = 0.125, so not shown beyond chance). It answered 213 on its own and 207 were right (the rule was right on
  200 of those 213): a wrong service on its own 6 times in 252, the rule 39. Its suspects were right 156 times in 157
  at "very likely", 51 in 56 at "likely" and 19 in 39 below; a verdict that read logs quotes the metrics-only numbers
  above. Logs came back for 103 of the 252, and the runs cost a mean $0.038 each. Nothing decided without AI moves:
  the no-AI rankings, the first look and "nothing stands out" read metrics only. Checked with no model too
  ([`test/eval-app-logs.test.js`](test/eval-app-logs.test.js)): the app reads the engine's own log lines up to the
  moment Claude's tools read to, so its logs tool answers as on the engine's documents.
- **A failed run is not an answer.** 13 runs from metrics alone and 45 with logs failed with no answer: the call to
  the strong model was lost with no status, and the run said "investigation failed". An earlier version of this README
  counted such runs as misses, and so reported logs ahead of metrics alone on a 60-outage sample, 6 to 0; on the
  outages both had answered, they were level. A failed run is now set aside in
  [`re2-app-path-failed.jsonl`](eval/records/re2-app-path-failed.jsonl) and
  [`re2-app-path-logs-failed.jsonl`](eval/records/re2-app-path-logs-failed.jsonl) and run again, and a test checks
  that none is left in the records scored above.
- **The design matters, not just the model.** The same model, given a code sandbox and the same telemetry, scored
  85.7% on the 252 outages. Case by case, Sherlog was right where that agent was wrong 22 times, and the reverse 5
  times (p = 0.0015).
- **Limits.**
  - These are benchmark numbers, not numbers from your systems. **Was Sherlog right?** and the fix checks record how
    it does on yours, in the dashboard's **Accuracy here**.
  - The app's own path ran its engine on Claude through Anthropic's API with the same models, as Forge LLMs cannot be
    called from outside Forge; the published app calls them through Forge.
  - The OPS-Lite and RCABench rows ran the agent on a random part of each test set, because of a fixed budget.
  - Published numbers were computed on other inputs, so they are quoted and not paired.
  - On the bank's data, a random forest trained on its labelled faults does better (84% against 79.1%).

**When Sherlog answers, and when it hands over.** Of the 38 hand-overs on the 252 outages, 37 came from the confidence
rule and 1 from the citation check. The citation check is a guard against invented evidence, not what usually
decides. What tells a cause from its victims is the blast-radius check (does the answer explain every abnormal
service through the call graph?) and, in drills and fix checks, the rollback. When Haiku's answer does not stand and
the call to Claude Opus is lost with no status (a dropped connection) through two retries with jitter, Haiku's verdict
goes to a person with its suspects and checked evidence, saying the stronger model could not be reached; only a run
with no verdict at all says "investigation failed".

**When there is nothing to find.** Every case above is an outage whose cause is a service Sherlog can see. Two
controls ask what it does otherwise, on this app's own path from monitoring (four metrics, with the call graph). First
without AI, on all 252 ([`eval/controls-rule.mjs`](eval/controls-rule.mjs), records in
[`eval/records/controls-no-fault.jsonl`](eval/records/controls-no-fault.jsonl) and
[`controls-root-hidden.jsonl`](eval/records/controls-root-hidden.jsonl)).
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
- **What Claude does with them** ([`eval/controls.mjs`](eval/controls.mjs), records in
  [`eval/records/controls-ai.jsonl`](eval/records/controls-ai.jsonl): 60 quiet windows, the 60 outages that followed
  them with the cause hidden, and 30 of those outages investigated three times each, on this app's path).
  - **Badly, when there is nothing to find.** On the 46 quiet windows where the alarm fired, Claude named a service on
    its own 28 times and handed over 18. With the cause out of sight, on the 56 outages where the alarm fired, it
    named a (wrong) service on its own 27 times and handed over 29. 13 of each were said "very likely". So the
    calibration a verdict quotes holds for outages whose cause Sherlog can see, not for a quiet window or a cause
    outside its view; and an incident is opened by a person or an alert, not by Sherlog's alarm.
  - **The same answer every time.** Investigated 3 times each, 30 of 30 outages got the same answer (or hand-over)
    every time, and 30 the same first suspect (right in 27).
- **Nothing stands out: a third outcome, off unless a Jira admin turns it on.** Plain code on the telemetry alone,
  before Claude is asked ([`src/nothing-stands-out.js`](src/nothing-stands-out.js)): when the first look's strongest
  reading is under 10 standard deviations above its healthy level, or under 30 with no service's latency or error rate
  abnormal in the last minute read, the run ends as **Nothing stands out**. It names no root cause, says why, keeps
  the first look and costs no model call; the resolve gate treats it as a hand-over, and a person can still click
  **Investigate with Claude anyway**.
  - **Chosen on design data, then checked once on held-out data**
    ([`eval/nothing-stands-out.mjs`](eval/nothing-stands-out.mjs), records in
    [`eval/records/nothing-stands-out-*.jsonl`](eval/records)). The signals and thresholds were picked, and rounded, on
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
    path's 60 real outages it stops none of the 50 right answers given alone, only 2 hand-overs; without the call
    graph, 1 of the 2 wrong answers and none of the 43 right ones. Held out, the engine of record's runs with logs
    would lose 5 of their 157 right answers alone (5 of 208 on all 252), and on the 13 outages it stops the no-AI
    first look still shows the cause first in 5. Claude on this app's path on held-out cases is not measured yet:
    [`eval/nothing-stands-out-ai.mjs`](eval/nothing-stands-out-ai.mjs) would run it, and plans about $9.78 at what the
    design runs cost.
  - **Why it is off: a start stated late.** RE2 states every outage's start exactly. Read with its start stated late,
    an outage is already in the 5 healthy minutes, and every reading looks weaker against them. Read 15 s late it
    stops 19 of the 252 outages, 30 s late 58, and 60 s late 188 of the 240 whose alarm still fired, 119 of them
    outages the no-AI first look still had right. An alert's start can trail an outage by that much, and the panel's "About 15
    minutes ago" is coarser still. So it is precise only where starts are exact, and the setting says so; when it
    stops a run, the panel and comment also say to investigate again with the time it started.
  - **Limits.** Designed and checked on RE2 alone. On RE3's 81 outages (code-level faults, as the app reads them) it
    stops 14, with no truth in this repository to say how many were right; on the simulator's 176 outages, the
    demo store's shop, 3; on the demo store's six outages and the sample, none. The held-out quiet windows' telemetry
    is not committed (its size): of these records, theirs are the only ones CI cannot recompute.
- **A guard on "very likely": measured, and not shipped.** Could a verdict be kept from saying "very likely" when no
  service's latency or error rate is abnormal? Six variants, and the bar each had to pass, were written down before
  any was measured ([`docs/very-likely-cap-protocol.md`](docs/very-likely-cap-protocol.md)). Each reads latency and
  error rate by the engine's own rules, with nothing tuned and no model call
  ([`eval/very-likely-cap.mjs`](eval/very-likely-cap.mjs), records in
  [`eval/records/very-likely-cap.jsonl`](eval/records/very-likely-cap.jsonl)). None passed, so none ships.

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
    given alone. Design: the 60 cases Claude ran on this app's path, the real outages counted over metrics with the
    call graph, without it, and with Loki's logs. Held out: the other 192 outages, with the engine of record's
    verdicts, as the protocol fixed when Claude had not run this app's path on them. The design column counts the
    13 runs that had failed with no answer as they ran again ([above](#how-accurate-is-it)).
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
- **Outside the measured record: said, not hidden.** In place of a guard, a verdict whose run read no service's
  latency or error rate abnormal in its last minute (the reading above, which the app computes as the run reads the
  telemetry, with the function "nothing stands out" uses in [`src/nothing-stands-out.js`](src/nothing-stands-out.js))
  does not quote what "how sure" has meant. Its answer, how sure and any hand-over stay as they are. Under the lozenge in the panel, in the internal comment, in
  Rovo's answer and in the rollback request it says instead: "No service's latency or error rate was abnormal in the
  last minute read. Sherlog's measured record covers outages that show there; on quiet windows like this it named a
  service on its own 22 times in 37. Check before acting." The side glance says "Outside Sherlog's measured record:
  check before acting." Measured with no model call on the records above ([`eval/score.mjs`](eval/score.mjs)
  `outsideFigures`), it shows on **15 of the 252 real outages (14 of them right answers given alone, none wrong and
  1 handed over)**, the same whether read from metrics with the call graph, without it or with Loki's logs; and on
  **22 of the 28 wrong names on quiet windows** (12 of the 13 said "very likely"), and on 5 of the 27 with the cause
  out of sight. So it asks a person to check 14 right answers in 252, and flags most of the services Claude named on
  quiet windows.

**Does "the fix is verified" mean it?** It is the claim that lets the resolve gate pass, so the error that matters is
a false clear: saying the outage stopped when it had not. [`eval/fixcheck.mjs`](eval/fixcheck.mjs) runs this app's own
fix check (plain code, no AI) on recorded windows where the outage had stopped and where it had not, read from a store
as the app reads your monitoring (records in [`eval/records/fixcheck-re2.jsonl`](eval/records/fixcheck-re2.jsonl),
[`fixcheck-lab.jsonl`](eval/records/fixcheck-lab.jsonl) and [`fixcheck-demo.jsonl`](eval/records/fixcheck-demo.jsonl)).

| Windows | The outage had not stopped: said stopped (false clears) | It had stopped: said not stopped (false alarms) |
|---|---:|---:|
| RCAEval RE2, real recordings, nothing fixed: each outage 3 minutes on | **0 of 241** | none recorded |
| A real running system: real rollbacks of a wrong service, and of the culprit | **0 of 10** | 11 of 29 |
| Sherlog's demo store, simulated: each outage rolled back at each service | 0 of 60 | 0 of 6 |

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
- **Limits.** Only 10 real wrong rollbacks, and real recoveries only from the lab. No source has traffic dropping
  without a fix (all ran steady load), so an outage that only seems to stop because load fell is not measured. On
  the demo store a wrong rollback leaves the outage exactly as it was, so its 0 of 60 holds by construction.

**Check every number here, in this repository, with no API key:**
- [`eval/records/`](eval/records) holds every case behind the table: the true cause, what each method named first,
  and for Sherlog's runs on the 252 outages the verdict and every tool call (no telemetry).
- `node eval/score.mjs` recomputes the table. CI fails if a figure in this README drifts from those records
  ([`test/readme-figures.test.js`](test/readme-figures.test.js)), or if the "how sure" wording on verdicts does.
- [`test/eval-replay.test.js`](test/eval-replay.test.js) replays recorded runs through this app's own JavaScript
  engine: the same telemetry, tool calls and suspects must give the same alarm, answer or hand-over and blast radius.
  CI replays all 252, one named test each (their telemetry is in [`eval/fixtures/`](eval/fixtures)).
- Scoring follows each benchmark's own evaluator (RCAEval folds `user-db` into `user`, for example). The protocols,
  data sources and the published baselines' runs are in Sherlog's engine repository.

## Where your data goes

| Run | Where it runs | What leaves Atlassian |
|---|---|---|
| Your monitoring, an attached file, the sample, the demo store (bundled in the app, with its fix check) | Inside Atlassian: Forge functions and Atlassian-hosted Claude | Nothing. Your store, and Loki if you add it, are read from Atlassian's servers after your Jira admin approves each address in Atlassian's own dialog. Their tokens are Forge secrets and are never sent back to a page |
| Alerts and incidents sent to the alert intake (its web trigger) | Inside Atlassian, as an attached file is | Nothing: the data comes in. The web trigger answers only with fixed words from the manifest (a static response), never with anything of the site's |
| Drills, Moriarty | Sherlog's lab (`sherlog-jade.vercel.app`), which breaks its own systems | Only the request. None of your data is in it |

- The app keeps a small summary of each run in its own storage, never the raw telemetry, and stores no account IDs.
  For the resolve gate it also keeps when the gate last ran, on which work item and what it decided, and, once an
  admin adds it from settings, which project, work types, workflows and transitions Sherlog changed (their IDs and
  names), so that **Remove the gate** undoes only that.
  Of the telemetry itself it keeps only this, rounded to 3 significant digits: for the first look's top 3 services,
  each one's most abnormal metric with its healthy level and its level at the alarm; and for the root cause's most
  abnormal metric, the same two levels and a 24-point outline of the 10 minutes, plus the outline after a fix check
  on your own store. When nothing stands out, which reading was strongest and how many standard deviations above
  normal, to one decimal.
- **Logs, with Loki added.** A run asks Loki once per service for the lines its LogQL lets through, in the 10 minutes
  read up to just after the alarm, and holds in memory only those whose level is WARN or ERROR: at most 500 a service
  and 1,000 in all, each cut to 500 characters. Claude reads them through its logs tool, at most 12 lines a call. The
  run keeps no log line. It saves how many lines it read from how many services (or why Loki could not be read), and
  for each logs call in the evidence trail the tool's count line ("2 WARN/ERROR and 0 INFO lines in the last 5 min"),
  never a line itself. Only the verdict's own words, the reason, ticket note and customer update Claude writes, can
  quote one.
- Teamwork Graph is asked only as the person looking, from Atlassian: when they open the panel on a root cause from
  your monitoring, and when they file the rollback request. Each answer holds only what that person can see, so it is
  never stored, and the investigation's own comment never carries it. The rollback request's description keeps the
  pull request and deploy the person filing it saw, for anyone who can see that request.
- Every Rovo action first opens the issue as the person asking, so it answers only about issues they can see.
- Every action that writes, from the panel or Rovo, is first checked against the asking person's own Jira permission:
  to edit the issue (for a demo incident, to create work items in the project). Without it, Sherlog writes nothing.
- Sherlog is not eligible for Atlassian's Runs on Atlassian badge, and cannot be while it reads your monitoring:
  reading a store your Jira admin names is configurable egress, which the program excludes (`forge eligibility`
  lists it). The optional lab's host is the other reason. The [Forge-only edition](#forge-only-edition-runs-on-atlassian),
  a separate app that reads no store and has no lab, is: `forge eligibility` reports its deployed version
  eligible.
- Investigations on Atlassian-hosted Claude are billed to the app's developer. Each site gets 20 an hour and 100 a
  day.

## How it is built

```mermaid
flowchart LR
    subgraph Jira["Jira and Confluence"]
        P[Issue panel<br/>and side-column glance]
        R[Rovo agent<br/>6 actions, MCP]
        T[Triggers<br/>new incident, attached file,<br/>rollback request done]
        W[Workflow validator<br/>optional resolve gate]
    end
    A[Your Alertmanager, Grafana alerting<br/>or push-incident.mjs]
    subgraph Forge["Forge, inside Atlassian"]
        Q[Queue + consumer<br/>up to 15 min, retried]
        E[Engine<br/>read-only tools,<br/>plain-code checks]
        L[Forge LLMs<br/>Claude Haiku, then Opus]
        S[(App storage<br/>run summaries)]
        I[Alert intake<br/>web trigger, static answers]
        H[Hourly sweep<br/>stopped runs marked failed]
    end
    M[(Your Prometheus-compatible store<br/>an address your admin approved)]
    K[(Your Grafana Loki, optional<br/>an address your admin approved)]
    X[Sherlog's lab<br/>demos only: drills, Moriarty]

    P --> Q
    R --> Q
    T --> Q
    A -- alerts, 10 minutes, secret --> I
    I --> Q
    H --> S
    Q --> E
    E <--> L
    E -- reads 10 minutes --> M
    E -. warnings and errors .-> K
    E --> S
    S --> P
    S --> R
    S --> W
    Q -- internal comment, Change, review --> Jira
    Q -. demos only .-> X
```

| | Real | Simulated or recorded |
|---|---|---|
| **Your incidents** | Your store's metrics, read from Atlassian; Claude on Forge LLMs; the checks; the comment, the Change, the review; the fix check on your store after your rollback | Nothing |
| **Create a demo incident** | The whole loop in your Jira: the investigation on Forge LLMs, the comment, the Change, the review | The shop behind the demo store is simulated (a different outage every hour), and its fix check replays that outage with the service rolled back |
| **Sample outage** | The investigation on Forge LLMs | The telemetry is one recorded outage of the simulated shop |
| **Break it for real, Moriarty** | Eight real processes in a cloud sandbox, a real fault, and a real rollback on the running system | They are Sherlog's own services, not yours |

Sherlog never rolls anything back in your systems: it files the request, and checks the fix after your team's rollback,
by itself when the request is marked done.

## Modules

| Module | What it does |
|---|---|
| `jira:issuePanel` | Investigate this incident, the demos, the verdict, **Was Sherlog right?**, the rollback request, **Verify the fix**, **Write the review**, earlier runs on the issue, and earlier incidents on the site with the same root cause (**Seen before**) |
| `jira:issueContext` | **Root cause** in an incident's side column: the verdict at a glance. A display condition shows it only on an Incident work type or a work item labelled incident |
| `jira:entityProperty` | The verdict as issue data for JQL, filters, boards and Automation: `sherlogState = answered` (or `handed_over`, `nothing_stands_out`), `sherlogRoot = payments`, `sherlogProof = fix_failed`, `sherlogConfidence >= 85` |
| `jira:globalPage` | The dashboard: how Sherlog has done on the site (accuracy, incident to verdict, hand-overs, fixes, repeat culprits), then the newest 300 runs |
| `jira:adminPage` | Settings: connect a Prometheus-compatible store or the demo store, and optionally Grafana Loki for logs, test the connection, turn automatic runs on or off, turn on **Nothing stands out** ([above](#how-accurate-is-it)), add or remove the resolve gate in one click, see whether it is on and has been seen working, and turn on its stricter mode: fail closed, separation of duties ([below](#optional-keep-incidents-open-until-the-fix-is-verified)); and the alert intake: its address, the project for new incidents, its secret (made, shown once, rotated) and an Alertmanager receiver to paste |
| `trigger` × 3 | A new Incident is investigated by itself. An attached `sherlog-incident/1` JSON file is investigated by itself. A rollback request moved to a done status has its fix checked by itself |
| `webtrigger` | The alert intake ([below](#store-not-reachable-from-the-internet)): Alertmanager, Grafana alerting or `scripts/push-incident.mjs` POST straight into Forge with a secret a Jira admin makes in settings, and no Jira API token. A firing alert group files one incident, investigated as any new one is; a `sherlog-incident/1` document is attached and investigated as an attached file is; a resolved group, or the 10 minutes after the rollback, checks the fix. Its response is static: it answers only with one of eight fixed outputs in the manifest |
| `consumer` + queue | Runs each investigation to the end (up to 15 minutes), outside any resolver's time limit. Delivery is at least once, so a repeated job is ignored, and an older run never overwrites a newer one |
| `scheduledTrigger` | Every hour, a sweep: a run that made no progress for 8 minutes (the limit after which the panel calls it stopped and a new run may start) is marked failed, with "This run stopped without finishing: it made no progress for 8 minutes. Start it again in the Sherlog panel.", so the dashboard, the glance and Rovo say so too. It reads the run-times index over the day and an hour before that limit, at most 300 runs in batches of 25, writes only the runs that stopped (each read again first, so one that moved on is left alone), and logs anything storage refuses |
| `llm` | Claude Haiku 5.5 and Claude Opus 5.5 through Forge LLMs |
| `rovo:agent` + 6 `action`s | The verdict, why not a service, a drill, the sample, the post-incident review, an investigation from monitoring |
| `rovo:mcp` | The same 6 tools for MCP clients through Atlassian's MCP server |
| `jira:workflowValidator` | Optional: an incident stays open until the fix is verified, or a person signs off; stricter if an admin chooses: it fails closed, and the person who signed off cannot resolve ([below](#optional-keep-incidents-open-until-the-fix-is-verified)) |

Permissions: `read:jira-work`, `write:jira-work`, `storage:app`, `read:space:confluence`, `write:page:confluence`,
for Teamwork Graph `read:graph:issue:jira`, `read:graph:deployment:external`, `read:graph:pull-request:external`, and
`manage:jira-configuration` ("Manage Jira global settings") for **Add the resolve gate for me**: Jira's workflow
endpoints ask for it to read a workflow, see which projects use it and which validators it offers, and update it. It
is used only there, as the app, after Sherlog checks that the person clicking is a Jira admin, and only on the
workflows of the incident project they pick.
Egress: Sherlog's lab, and the monitoring addresses your admin approves: the store's and, optionally, Loki's. The alert
intake adds no scope and no egress: a web trigger is inbound, and its static response sends back only the manifest's
fixed words. The hourly sweep reads and writes the app's own storage only.

**A major version.** Adding the Teamwork Graph scopes and `manage:jira-configuration` is a scope change, so this is a
new major version of the app ([Forge versions](https://developer.atlassian.com/platform/forge/versions/)). A site that
already has Sherlog keeps its version, without the Teamwork Graph line or the one-click gate, until an admin approves
the new scopes; a new install gets them at once. The Forge-only edition has the same scopes: they are Atlassian's
own APIs, with no egress.
Atlassian requires an organization admin to install an app with Teamwork Graph scopes.

### Teamwork Graph: the deploy and pull request

**What it needs.** A Jira site with Bitbucket, GitHub or GitLab connected to Jira, whose CI/CD sends deployments to
Jira with the work item's key (for example a GitHub Actions job with `environment: production`, or a Bitbucket
Pipelines deployment step), and the new scopes approved. A site without that data, or whose admin has not approved
the scopes, sees what it saw before: the kube-state-metrics line, or no deploy line. Teamwork Graph's API is in
Preview, and a missing scope or missing data comes back empty, with no error.

**How it is found.** As the person, Jira's search finds the 10 work items most recently updated, from a day before
the outage on, that were deployed to production (`deploymentEnvironmentType ~ "production"`). For each, Teamwork
Graph's curated query `jiraWorkItemLinkedExternalDeployments` gives its deployments, and for the one named,
`jiraWorkItemLinkedExternalPullRequests` its pull requests. Only a run on your own monitoring with a root cause asks:
never the demo store, an attached file, the sample, a drill or a hand-over.

**How it is matched, conservatively: no match, nothing shown.**
- A deploy counts when it succeeded, went to an environment of type production, and went out in the 30 minutes before
  the outage began (or the 60 s after it), the window kube-state-metrics' line uses.
- It is the root cause's when the service's name is a whole word, ignoring case, of the deployment's name, its
  pipeline's name, or the repository its link points into. A hyphen or an underscore joins a word: `payment` matches
  "Deploy payment" and `acme/payment`, not `payment-api`, `deploy-payment` or `payments`. The work item's components
  and title are not used: a work item can touch several services.
- Its pull request is a merged one on the same work item, last updated by the time the deploy went out, in the
  deploy's own repository or one named for the service. With none, the deploy is named alone.
- When several deploys match, the newest is named and the others counted.

## Connect your monitoring

<p align="center"><img src="docs/screenshots/settings.png" width="640" alt="Sherlog settings: the store URL, an optional token, and What sends metrics to your store: Kubernetes with cAdvisor and kube-state-metrics, Kubernetes with Istio, OpenTelemetry SDKs sending OTLP, or Custom JSON"></p>

**Apps → Sherlog settings** (Jira admins): Prometheus, Grafana Mimir, Thanos, VictoriaMetrics or Grafana Cloud.
- **The store's address and token**, then **Test connection**.
- **What sends metrics to your store.** Pick a preset and the four queries (latency, error rate, CPU, memory) are
  filled in, in the metric names each project documents:
  - **Kubernetes:** CPU and memory from cAdvisor (`container_cpu_usage_seconds_total`,
    `container_memory_working_set_bytes`), matched to Deployments through kube-state-metrics (`kube_pod_owner`,
    `kube_replicaset_owner`) as kubernetes-mixin does. Latency and errors come from your services' OpenTelemetry
    HTTP server metrics (`http_server_request_duration_seconds`). Each Deployment is a service.
  - **Kubernetes with Istio:** latency and errors from Istio's `istio_request_duration_milliseconds` and
    `istio_requests_total`, by the workload that answered; CPU and memory as above.
  - **OpenTelemetry over OTLP** (Prometheus, Grafana Mimir, Grafana Cloud, VictoriaMetrics): the HTTP server metrics,
    and the process metrics `process_cpu_time_seconds_total` and `process_memory_usage_bytes`, by `job` (where
    Prometheus, Mimir and Grafana Cloud put `service.name`). For VictoriaMetrics with `-opentelemetry.usePrometheusNaming`,
    pick `service_name` instead.
  - **Custom:** write the queries yourself as JSON. Settings saved before presets existed open here, unchanged.

  Each query returns one series per service. The queries stay editable as JSON (**Show the queries as JSON**), for
  anything a preset does not fit. For example, a cluster with more than 80 Deployments adds a `namespace="…"`
  matcher there.
- **The service label.** After **Test connection**, the label field lists the label names on the series your
  queries read (from the store's `/api/v1/labels`, with the same token). You can still type one that is not listed.
  It shows even when the queries fail, so you can pick the label they should group by.
- **Checked field by field.** A missing URL, JSON that does not parse, a missing query or a bad `deploy_label` is
  shown beside the field it is about, in words that say what to fix, before anything is sent.
- **Optionally, `calls`: which service calls which.** **Find who calls whom** fills it from your store's own
  service-graph metrics (`traces_service_graph_request_total` from an OpenTelemetry or Tempo service graph, or Istio's
  `istio_requests_total`) for you to read before saving. With none saved, Sherlog looks for them at every run and says
  the graph was found, not given. Without a graph it still finds the service that went wrong, but cannot tell a cause
  from a service it slowed down.
- **Optionally, `deploy_label`.** Sherlog matches a service to a Kubernetes Deployment of the same name. If yours are
  named otherwise, give the `kube_replicaset_labels` label that holds the service name, for example
  `label_app_kubernetes_io_name`.
- **Optionally, Loki, for logs.** Give Grafana Loki's base URL (on Grafana Cloud, `https://logs-prod-…grafana.net`), a
  token if it needs one (a bearer token, or `user:token` for Basic auth: on Grafana Cloud, your Loki user ID and an
  access policy token with `logs:read`), and the LogQL each service's lines are read with, `$service` standing for its
  name as your queries' service label holds it. The default is
  `{service_name="$service"} |~ "(?i)err|warn|exception|fatal|panic|fail|timeout|timed out|refused|unavailable|retry|severe|crit"`:
  Loki 3 gives every stream a `service_name`, and the filter lets through every line the level rule below could call
  a warning or an error. Sherlog keeps a line when its level is WARN or ERROR: as a `level` or `detected_level` label
  states it, else as the line does (`level=error`, `[WARN]`, a timestamp then `ERROR`), else by its words
  (`exception`, `timeout`, `refused`…). That is the engine of record's rule, and it gives the engine's level on all
  55,057 log lines of the 252 RE2 outages. A line is placed at its 5-second tick of the 10 minutes, as the engine's
  converter places them ([`src/loki.js`](src/loki.js)). Loki's address is approved in Atlassian's dialog like the
  store's, under its own name. **Test connection** reads the first 3 services' lines of the last 10 minutes and says
  how many, or what Loki answered (its own words for a LogQL it cannot parse). If a run cannot read Loki, or Loki takes
  over 2 minutes, the run goes on from the metrics and the verdict says the logs were not read, and why.
- **Optionally, "Say when nothing stands out"**, off unless you turn it on: a run from your monitoring whose readings
  look like a quiet window's ends as **Nothing stands out**, without asking Claude
  ([how it was measured, and why it is off](#how-accurate-is-it)). Turn it on only where your incidents' start times
  are exact.

Limits today:
- Prometheus-compatible stores only.
- To be read by Sherlog itself, the store must be reachable from the internet. Otherwise, push its 10 minutes
  ([below](#store-not-reachable-from-the-internet)).
- 2 to 80 services.
- A gap longer than one reading is refused rather than invented.
- The deploy named is a new ReplicaSet only: a rollback to an earlier revision, a StatefulSet or DaemonSet, a
  config-only change and anything outside Kubernetes are not seen.
- The Teamwork Graph line needs deployments sent to Jira ([above](#teamwork-graph-the-deploy-and-pull-request)). It
  reads 10 work items and the first 25 deployments and pull requests of each, so a deploy whose work item was last
  touched more than a day before it went out, or one opened long after the outage, may be missed. It shows only in the
  panel and the rollback request, as the person looking sees it. It needs no deployment tool in Kubernetes, but
  Bamboo's deployments are not found ("these do not work for Bamboo deployments", Jira's own search).
- Logs from Grafana Loki only, read up to just after the alarm: Claude's logs tool never shows a later line, so none
  is read. At most 500 lines a service and 1,000 in all, each cut to 500 characters; read this way, the 252 RE2
  outages hold at most 373 a service and 612 in all. No `X-Scope-OrgID` header is sent, so a multi-tenant Loki needs a gateway that sets it (Grafana
  Cloud needs none). The demo store has no logs.

### Store not reachable from the internet?

Sherlog reads a connected store from Atlassian's servers, so a store in a private network cannot be connected. Send
the incident's 10 minutes from inside your network instead. There are two ways in, and the first needs no Jira API
token.

**The alert intake: straight into Forge, with no Jira API token.** Sherlog has a web trigger of its own
([`src/intake.js`](src/intake.js)). Alertmanager, Grafana alerting or `scripts/push-incident.mjs` POST to it with a
secret a Jira admin makes in Sherlog settings:
- a **firing alert group** (Alertmanager's webhook, version 4, or Grafana alerting's webhook contact point, version 1)
  files one incident in the project picked in settings, titled and described from its earliest alert, as `--serve`
  below does. With a store Sherlog can read (or the demo store) and automatic runs on, it is investigated from it at
  once, as any new incident is; otherwise its description says to send its 10 minutes. A repeat notification of a
  group already filed adds nothing; its **resolved** notification lets the group go (so its next outage is a new
  incident) and, for an incident investigated from monitoring whose rollback request is done and whose fix is not yet
  verified, checks the fix again from the store, as moving the request to done does. That record is kept in the
  app's storage, so a restart forgets nothing;
- a **`sherlog-incident/1` document** is checked as an attached file is (the engine's own reader, the 2 MB limit, an
  after-window's two fields) before anything is written, then attached as the app to the work item `?issue=KEY`
  names, or to the incident an after-window names, or to a new incident (`?summary=` its title), and investigated,
  or its fix checked, exactly as an attached file is. Only work items of the intake's project are written to.

Set it up in **Apps → Sherlog settings**, as a Jira admin:
1. Under **Project for new incidents**, type the project's key and click **Save the project**. Sherlog asks Jira
   whether it knows it.
2. Click **Make the secret**. Sherlog shows it once, in a warning: copy it then. **Rotate the secret** makes a new
   one, and the old one stops working at once. It is kept as a Forge secret and never sent back to a page.
3. Copy the **Address, to POST to** (the URL Forge gives this installation's web trigger) and the receiver the page
   shows for Alertmanager, which reads the secret from a file rather than holding it:

```yaml
receivers:
  - name: sherlog
    webhook_configs:
      - url: https://…/x1/…   # the address in Sherlog settings
        send_resolved: true
        http_config:
          authorization:
            type: Bearer
            credentials_file: /etc/alertmanager/sherlog-intake-secret
```

For Grafana alerting, add a webhook contact point with the address, and the secret as the Authorization header's
credentials (scheme Bearer). Then `push-incident.mjs` sends the 10 minutes with `--to-webtrigger`:

```bash
export SHERLOG_INTAKE_SECRET=...   # the secret from Sherlog settings
npm run push-incident -- --store http://prometheus:9090 --preset kubernetes --to-webtrigger https://…/x1/…              # a new incident
npm run push-incident -- --store http://prometheus:9090 --preset kubernetes --to-webtrigger https://…/x1/… --issue OPS-123
npm run push-incident -- --store http://prometheus:9090 --preset kubernetes --to-webtrigger https://…/x1/… --after --issue OPS-123
```

How it is kept safe. Forge's own documentation says "Web trigger URLs are publicly available and are not
authenticated by the Forge platform", so the intake refuses everything until a secret is made, and then anything
without it. Each check comes before the next, and the body is read only after the secret: a POST; one
`Authorization: Bearer` header holding the secret, compared in constant time (their SHA-256 digests, so its length
does not show); a body of at most 2,000,000 bytes; 240 requests an hour for the site (an alert group is sent again
every few minutes while it fires, and the investigations it starts still count toward the site's 20 an hour); JSON
that is one of the two shapes above; a project picked.
Its response is static (`response: type: static` in the manifest): the function names one of eight outputs, each with
fixed words, so nothing of the site's goes back to whoever calls it, and the Forge-only edition stays eligible for
Runs on Atlassian ("only `static` web triggers are eligible", Forge's manifest reference). The caller learns 202
(taken), 400 (not something Sherlog reads, or a work item outside the intake's project), 401 (no secret), 405 (not a
POST), 409 (no project picked yet), 413, 429, or 500 (Sherlog or Jira failed: Alertmanager sends it again).
Atlassian attaches no user to a web trigger's call, so every write is the app's, and Jira tells Sherlog's own
triggers nothing of the app's own work items and attachments: the intake hands each to them itself. A web trigger
runs for at most 55 seconds, so the investigation is queued as every other is.

**Jira's REST API, with an API token.** [`scripts/push-incident.mjs`](scripts/push-incident.mjs) also attaches the
file to Jira itself. Run it on any machine that reaches the store, with Node.js 24 and a copy of this repository (no
`npm install`). It takes the settings page's JSON (`queries`, `service_label`, and optionally `calls` and `rename`) or
a preset, and builds the `sherlog-incident/1` file with the app's own code: the file the app would build from the
store itself. It checks the file with the app's own reader and 2 MB limit before sending anything, to the intake as
above or to Jira. Four modes with Jira:

```bash
export STORE_TOKEN=...   # only if the store needs one, as settings take it
# 1. write the file, to attach by hand
npm run push-incident -- --store http://prometheus:9090 --config sherlog.json --at 2026-12-05T09:30:00Z --out incident.json
# 2. attach it to a work item, or file an Incident and attach it there
export JIRA_SITE=https://your-team.atlassian.net JIRA_EMAIL=you@example.com JIRA_API_TOKEN=...
npm run push-incident -- --store http://prometheus:9090 --preset kubernetes --issue OPS-123
npm run push-incident -- --store http://prometheus:9090 --preset kubernetes --project OPS --summary "Checkout is slow"
# 3. after the rollback: attach the 10 minutes to now, and the app checks the fix
npm run push-incident -- --store http://prometheus:9090 --preset kubernetes --after --issue OPS-123
# 4. receive Alertmanager's webhooks: one incident per firing alert group, and mode 3 by itself once its rollback is done
export WEBHOOK_TOKEN=...   # the bearer token Alertmanager sends
npm run push-incident -- --store http://prometheus:9090 --preset kubernetes --project OPS --serve 9095
```

- **The 10 minutes.** The 5 before the outage started (`--at`) and the 5 after, ending no later than now. Without
  `--at`, the last 10 minutes.
- **A new incident** is an Incident, or a Task labelled `incident` where the project has no Incident type.
- **Alertmanager.** The start is the earliest firing alert's `startsAt` in the group. That is when it began firing,
  after its `for:`, so for an alert with a long `for:`, push by hand with `--at` and the real start. A repeat
  notification for a group already filed adds nothing; its resolved notification (keep `send_resolved` on) lets the
  next one file anew. This is kept in memory. When the store or Jira fails, the script answers 500 and Alertmanager
  sends the notification again.
- **Tokens** come from the environment and are never printed, the intake's secret too. The Jira account needs Create
  attachments (and Create work items for a new incident).
- **What the app does.** The attachment starts an investigation by itself, as any attached `sherlog-incident/1` file
  does: the app reads the file inside Atlassian and fetches nothing for that incident. The verdict, comment, rollback
  request and review work as usual. The deploy check reads the store, so these incidents don't get it. If the site
  also has a store connected with automatic runs on, a new Incident is first investigated from that store, and the
  file waits for **Investigate** in the panel; use `--issue` there.
- **The fix check.** After the rollback, `--after --issue KEY` reads the 10 minutes to now and attaches them to the
  incident as its after-window: the same `sherlog-incident/1` document with two more fields, `"window": "after"` and
  `"incident": "KEY"`. The app tells it from the incident's own file by that field, and checks the fix instead of
  investigating. It reads the incident's own file again and makes the store check's comparison on the two files: the
  last minute of every reading against the incident's healthy baseline. The result is kept, said on the incident and
  the rollback request, and shown in the panel in the store check's words ("The fix is verified", "The outage's
  symptoms stopped", "The fix did not clear it"). The file can also go on the rollback request. The app refuses, in a comment where the file was
  attached and keeping nothing, an after-window with no incident run, no rollback request yet, a fix already
  verified, a malformed document, the incident's own 10 minutes again, or a different work item. Moving the request to Done alone does nothing for
  these incidents: the check waits for the file. Like any run from a file, the resolve gate below does not hold them.
- **`--serve` does it by itself.** For each incident it filed, it asks Jira for the incident's links every 2 minutes
  (`--poll SECONDS` changes this). When the rollback request Sherlog filed and linked (its summary ends "root cause of
  KEY (Sherlog)") reaches a done status, it attaches the after-window once. A declined or cancelled request does not
  count, as in the app. A failed read or attach is tried again at the next poll. It stops asking after a week, and
  like the alert groups this is kept in memory: after a restart, push with `--after`.
- **Not Runs on Atlassian.** Neither way in changes the egress the app declares. As published it still declares
  egress (Sherlog's lab and the store address an admin approves), so it is still not eligible. The
  [Forge-only edition](#forge-only-edition-runs-on-atlassian) is these paths alone, with no egress declared.

## Optional: keep incidents open until the fix is verified

The **Sherlog fix check** validator stops an incident from being resolved while Sherlog's answer from monitoring
waits on its fix check. It is off until a Jira admin adds it, in one click or by hand.

**One click.** In **Sherlog settings**, a Jira admin picks the **Incident project** (already picked when only one
project has a work type whose name says incident, the rule Sherlog uses for incidents) and clicks **Add the resolve
gate for me**. Sherlog, as the app, after checking that the person asking is a Jira admin:
1. reads the project's incident work types, and the workflow each uses (`POST /rest/api/3/workflows`, by project and
   work type);
2. refuses, changing nothing and saying why, a workflow that is read-only (such as Jira's built-in one), one that
   another project uses too (`GET /rest/api/3/workflow/{id}/projectUsages`), one with no transition that resolves
   an incident, or one on which Jira does not offer Sherlog fix check (`GET /rest/api/3/workflows/capabilities`);
3. adds Sherlog fix check to every transition that resolves an incident and lacks it: each transition into a
   Done-category status (not the create transition), except one that closes the incident without resolving it, so a
   false alarm can always be closed. Left alone is any transition whose own name or whose target status's name says
   cancel, cancelled or canceled, declined, rejected, won't do or won't fix, duplicate, abandoned or withdrawn (in any
   case: the same rule that keeps a declined or cancelled rollback request from running the fix check). It sends
   each workflow back as it read it, with that one validator more, at the version it read, so a change made
   meanwhile is refused rather than overwritten (`POST /rest/api/3/workflows/update`). The workflow's history shows
   "Sherlog added its fix check validator to Resolve, Close."

It says exactly what it changed, and what it left alone: "Added Sherlog fix check to "Incident workflow": Resolve,
Close. Left alone, as they close without resolving (cancelled, declined, rejected, won't do or a duplicate):
"Incident workflow": Cancel. Nothing else in the workflow changed." A second click finds it already there and
changes nothing. Settings then say "Resolve gate: on for
INC, fails open" with the workflow and transitions, and an incident's **Root cause** glance has one line, "Resolve gate
on in INC: this incident stays open until the fix check clears or someone signs off in the Sherlog panel."
**Remove the gate** takes off only the validators Sherlog added, from the transitions it added them to: one an admin
added by hand stays. Sherlog keeps one project's gate at a time. Every failure is said in words, with what Sherlog
was doing; Jira's own error is quoted.

**Team-managed and company-managed.** Both go through the same endpoints: Jira's reference gives a workflow's scope as
"`GLOBAL` for company-managed projects and `PROJECT` for team-managed projects", and its update takes both. A
team-managed project's workflow is its own, so no other project is asked about; a company-managed workflow is changed
only when no other project uses it. The validator itself is offered to both kinds (`projectTypes` in the manifest).
The validator runs on every work type that shares the workflow, and lets through any work item Sherlog has not
answered from monitoring.

**Checked on a live site.** On a Jira Service Management site, as a Jira admin
([`docs/live-checks/2026-12-05-resolve-gate.md`](docs/live-checks/2026-12-05-resolve-gate.md)): Add put Sherlog fix
check on the incident workflow's Cancel, Close and Resolve (the version before Cancel was left alone: on a site gated
by it, **Remove the gate** and add it again to take it off Cancel), and nothing else changed; resolving a demo incident
Sherlog had answered was refused with the words above; after the rollback request and "The fix is verified" it went
through; a second Add answered "already on"; Remove took off only Sherlog's validators. Not tried live: a shared
workflow and Jira's built-in one (refused in the tests), and a team-managed project. If Jira refuses the app (401 or
403), its app user lacks the permission to edit workflows, and the gate is added by hand.

<p align="center"><img src="docs/screenshots/gate-setup.png" width="760" alt="Sherlog settings on a live site: Resolve gate: on for INC, fails open. Sherlog added its fix check to the INC incident management workflow (Cancel, Close, Resolve). The incident project picker, Add the resolve gate for me and Remove the gate, and Resolve gate: seen working on INC-8, just now. It let the transition through."></p>

**By hand,** as a fallback or for a workflow Sherlog refuses:
1. Open the workflow your incidents use: **Project settings → Workflows** (or **Workflow** in a team-managed
   project), then edit it.
2. Select each transition that resolves an incident, for example the ones to **Resolved** or **Done**, and not one
   that cancels or declines it, so a false alarm can still be closed.
3. Add a rule, a validator, and pick **Sherlog fix check**.
4. Save or publish the workflow.

Forge offers an app's validator to company-managed workflows only unless the app declares team-managed too, so
another app's validator can be missing from a team-managed project's editor. Forge's documentation says an app's
validator is added in Jira's new workflow editor.

**Seen working.** Once the gate has run, **Sherlog settings** shows when, on which work item and what it decided, for
example "Resolve gate: seen working on INC-12, 2 hours ago. It kept the work item open." Until then it says nothing of
it. Sherlog keeps only that: the last run's time, work item and decision.

What a person then sees:
- **Blocked.** Resolving an incident whose fix Sherlog has not verified shows Jira's error with the next step, for
  example: "Sherlog named checkout as the root cause and has not seen a fix work yet. In the Sherlog panel on this
  incident, request the rollback, then Verify the fix, or choose Resolve without the fix check and give a reason."
- **Through.** Once **Verify the fix** finds the outage stopped, the transition goes through.
- **Signed off.** **Resolve without the fix check** in the panel takes a reason. The reason is posted as an
  internal comment in the person's name. The panel shows who signed off, when and why; Sherlog keeps the name shown
  on that comment and the comment's ID, never an account ID. It counts for this verdict only; a new investigation needs
  a new sign-off.

By default it fails open. The transition goes through for:
- an issue Sherlog has not answered from monitoring;
- a handover to a person, or a run where nothing stood out;
- a run still working, or one that failed;
- a moment when Sherlog's storage cannot be read, unless it is set to fail closed (below).

**A stricter gate, if you want one.** Two settings in **Sherlog settings**, each off until a Jira admin turns it on
and clicks **Save**:
- **Resolve gate: fail closed.** When Sherlog cannot read its record of a work item, its sign-off, or Jira's comment
  that says who signed off, the gate keeps the work item open, and Jira's error says why and to try again. While storage
  fails it holds every work item that takes that transition, not only Sherlog's incidents: it cannot tell which they are.
  The setting itself is kept in Sherlog's storage: if Sherlog cannot read even that, it cannot know you chose it, and
  lets the transition through (and logs it).
- **Resolve gate: separation of duties.** A sign-off counts only when someone other than the person who signed off
  resolves the incident. Jira tells the gate who is resolving. Who signed off comes from Jira's own record, the author
  of the sign-off's internal comment, so Sherlog still keeps no account ID. If that comment is deleted, the sign-off
  no longer counts. If Jira cannot be asked about it, that is a failure to read: the transition goes through unless
  the gate is also set to fail closed. The panel says so before and after someone signs off.

It reads Sherlog's own storage, never the `sherlog.verdict` issue property, which anyone who can edit the issue can
change. Adding it for you needs `manage:jira-configuration` ([permissions](#modules)); the gate itself
needs nothing more, and by hand Sherlog never edits your workflows.

## Forge-only edition (Runs on Atlassian)

[`editions/forge-only`](editions/forge-only/manifest.yml) is Sherlog with a manifest of its own, registered as a
separate app, that fetches nothing over the internet, and `forge eligibility` reports it eligible for Runs on
Atlassian ([below](#forge-only-edition-runs-on-atlassian)). Its `src/` and
`static/` are links to this repository's own, so both editions run the same code. Its functions come from
[`src/forge-only.js`](src/forge-only.js), which turns on one switch ([`src/edition.js`](src/edition.js)) before
Jira calls anything.

- **What it drops.** The whole `permissions.external` block: no store address an admin approves, and no lab. The
  panel's demos are the sample outage alone (no drills, no Moriarty), and the Rovo agent and MCP have 5 tools, without
  the drill. Settings keep no store but Sherlog's demo store: any other URL is refused, on the server too, with "This
  edition reads no store over the internet: send incidents to its alert intake (Sherlog settings) from Alertmanager
  or scripts/push-incident.mjs." A Loki URL is refused the same way. With no store of your own there is no deploy
  check.
- **How incidents get in: the alert intake.** This edition's settings page opens with it, as its way in
  ([above](#store-not-reachable-from-the-internet)): Alertmanager or Grafana alerting POST their alert groups to its
  web trigger, which files one incident per firing group, and
  [`scripts/push-incident.mjs`](scripts/push-incident.mjs) `--to-webtrigger`, run inside your network, sends each
  incident's 10 minutes (`--issue KEY`), and the 10 minutes after the rollback (`--after --issue KEY`) for the fix
  check. No Jira API token anywhere, and nothing fetched: the data comes in, and the web trigger's response is static.
  Attaching the file through Jira's REST API (`--issue`, `--project`, `--serve` with an API token) still works too.
  The demo store, built into the app, still works. Everything else is the same: Atlassian-hosted Claude, the verdict
  and its checks, the Rovo agent and MCP, the glance, the dashboard, the rollback request, the review, the resolve
  gate and the hourly sweep.
- **Register and deploy it.** With the Forge CLI, after `npm install` at the repository's root:

  ```bash
  cd editions/forge-only
  forge register "Sherlog for Jira, Forge-only"   # writes this edition's own app id into its manifest.yml
  forge deploy -e development                      # says whether this version is eligible for Runs on Atlassian
  forge eligibility -e development                 # and if not, which rule it breaks
  forge deploy -e production && forge eligibility -e production
  forge install --site YOUR-SITE.atlassian.net --product jira -e production
  ```

  It needs no Forge variables. `forge lint` in the folder works once the app is registered: its server-side check
  needs the app id.
- **Checked on the platform.** The edition is registered as its own app
  (`ari:cloud:ecosystem::app/62ac320f-8e62-42e5-a1f4-def5883a4a48`). On 5 Dec 2026 `forge eligibility -e development`
  answered: "The version of your app [2.0.0] that's deployed to [development] is eligible for the Runs on Atlassian
  program." ([`docs/eligibility/2026-12-05-development.txt`](docs/eligibility/2026-12-05-development.txt)), and after
  its production deploy, "The version of your app [2.1.0] that's deployed to [production] is eligible for the Runs on
  Atlassian program." ([`docs/eligibility/2026-12-05-production.txt`](docs/eligibility/2026-12-05-production.txt)).
  Those versions had no web trigger or scheduled trigger: the version with the alert intake and the sweep is put to
  `forge eligibility` the same way once deployed.
- **What is checked without registering.** [`test/edition.test.js`](test/edition.test.js) reads the manifest against
  the six rules `forge eligibility` reports (`HAS_DEFINED_EGRESS`, `HAS_REMOTES`, `HAS_CONNECT_MODULES`,
  `HAS_EXPOSED_CREDENTIALS`, `HAS_EGRESS_WEBTRIGGER_MODULE`, `HAS_NON_DARE_COMPLIANT_SQL_MODULE`): no `external`, no
  address of any host, no remotes, Connect modules or providers, no SQL, and one web trigger whose response is
  `static`, each of its outputs a key, a status code and fixed words, and exactly the outputs the code answers with
  (Forge's reference: "only `static` web triggers are eligible for the Runs on Atlassian program"). It also checks
  that the manifest has every module of the full edition's but the drill, the same scopes, and that only
  `src/shared.js` imports Forge's fetch, where both guards stand. The platform decides the rules, so only `forge eligibility` after a
  deploy proves the badge, and the program's data residency requirement rests on Forge's own storage.
- **The full edition stays not eligible.** It reads a team's store, which is configurable egress, and Forge does not
  let an app that turned that on in production turn it off again; its lab's host is declared too.
- **Never install both on one site.** They are two apps answering the same Jira events: every attached
  `sherlog-incident/1` file, and every new incident while each has a store with automatic runs on, would be
  investigated twice, with two internal comments, two verdicts and two Atlassian-hosted Claude bills (each app keeps
  its own count of 20 an hour and 100 a day). Each has its own storage, so neither sees the other's runs, and Jira
  would show two Sherlog panels, glances and Rovo agents.

## Tests and CI

`npm test` runs 4,332 tests with no login, in about half a minute on a laptop: 4,330 pass, and 2 are marked todo because they record
two known gaps in how the port prints Python values (`1e-05`, and escapes beyond ASCII), which no recorded case
reaches. Here is what they are, so the number means something:

| Kind | Tests | What each one checks |
|---|---:|---|
| Recorded cases, each against the Python engine of record | 3,136 | One real recorded case per test, named after it: the 252 RCAEval RE2 outages (each run replayed, plus its alarm tick and both whole no-AI rankings), the 81 held-out RE3 outages (the same), and the simulator's 176 outages and 1,100 recorded investigations. No case differs |
| Properties ([fast-check](https://github.com/dubzzz/fast-check)) | 84 | A rule that must hold for any input, tried on 100 fresh random cases per run: the verifier, the blast radius, the hand-over rule, the resolve gate, the limits, the start from alerts, the calibration, the words a person reads |
| Unit and integration | 1,016 | One behaviour each, written by hand: every branch, refusal and boundary of the engine port, the store reads and the Forge glue (with Forge mocked), the resolve gate's installer against a fake Jira answering its workflow endpoints, the alert intake as Forge hands a web trigger its requests, and the hourly sweep over Forge's storage, as it pages and batches |
| Rendered UI | 96 | A page or component rendered by `@forge/react`'s own reconciler outside Jira, each resolver answered as `src/index.js` answers it: what a person sees (headings, buttons, lozenges, tabs, messages) and what their clicks send, for a verdict, a hand-over, a run where nothing stood out, a verdict outside its measured record, a hand-over when Claude Opus could not be reached, a run in progress, an error, the loop's next steps, the deploy and pull request from Teamwork Graph, the sign-off, the incidents seen before, a demo incident, the dashboard's figures and rows, the settings page's "nothing stands out", resolve gate and Loki fields, **Add the resolve gate for me** and its line in the glance, the glance's line for a verdict outside its record, the alert intake's address, secret and Alertmanager receiver, and the Forge-only edition's panel and settings page |

How we know the tests would catch a mistake:
- **Mutation testing** ([Stryker](https://stryker-mutator.io)) changes the code that decides a verdict, one small mistake
  at a time, and checks that some test fails: 638 of 643 changes caught (99.2%) in the gate, the verifier and verdict,
  the checks, the start from alerts, the limits and the calibration. The 5 left change nothing a run can see.
  Run on its own against `test/gate-setup.test.js`, the one-click resolve gate's installer (`src/gate-setup.js`):
  410 of 411 caught (99.8%). The one left makes an empty `catch` return nothing instead of an empty string, which
  reads the same. Run on its own against their tests, the alert intake (`src/intake.js`), the webhook reader it shares
  with the push script (`src/alerts.js`), the hourly sweep (`src/sweep.js`), the intake's limit and the gate's rule
  for transitions it leaves alone: 597 of 597 caught (100%), one of them by a timeout (a loop made endless).
- **Coverage** of `src/` but the pages' `.jsx`: 99.9% of lines, 98.3% of branches, 99.6% of functions. The pages are
  checked by the rendered UI tests instead (`test/ui-*.test.js`, rendered by [`test/ui-render.js`](test/ui-render.js)).
- The unit tests found three real bugs, now fixed: names such as `constructor` matched inherited object keys (and
  could crash the verifier), `logs: null` was read as no logs, and the resolve gate's wording after the team marked a
  verdict wrong.

[CI](.github/workflows/test.yml) runs on every push, with actions pinned to commits:
- the tests, failing under a coverage floor of 99% of lines, 95% of branches and 99% of functions;
- type checking of `src/` by `tsc` from its JSDoc (`npm run typecheck`), and ESLint with React's rules of hooks
  (`npm run lint`), failing on any error or warning;
- mutation testing, failing under a score of 98%;
- `npm audit` on what ships, failing on any high or critical advisory;
- gitleaks, for secrets in what was pushed;
- [Semgrep](https://semgrep.dev)'s JavaScript, React, Node.js and secrets rules over the code, failing on any finding;
- every page bundles, and every function either edition's manifest names is exported.

## Accessibility

Sherlog is built from Atlassian UI Kit components. A static check in CI, [`test/a11y.test.js`](test/a11y.test.js),
reads every page's source and fails if:
- a `Select`, `Textfield`, `TextArea` or `Toggle` has no `Label` pointing at it;
- an image has no alt text;
- a lozenge has no words in it, so a status would be shown by colour alone (each check on a verdict reads, for
  example, "✓ Citations checked by code");
- a spinner, progress tracker or set of tabs has no accessible name.

It reads the source as text, so it can miss a shape it does not know. So on 5 Dec 2026 we also checked the published
app's issue panel on a live Jira site in Chrome, after a demo incident's fix was verified:
- **What a screen reader is given** (Chrome's accessibility tree, which screen readers read): all 12 controls in the
  panel had a name, the tabs are tabs, and the chart has a text alternative in the sentence under it (healthy level,
  just after the alarm, end of the window). One fault: the "How sure, and from what" toggle was named "How sure, and
  from what chevron-down", its icon's name read out with it. Fixed: the toggle has no icon and its name says its state,
  **Show** or **Hide** how sure, and from what, since UI Kit's Button takes no `aria-expanded`.
- **Keyboard only:** Tab moved through the space picker, the rollback request's link, the toggle, Seen before's link,
  the tabs and the chart, in reading order, with a visible focus ring; the disabled review button was skipped; the
  arrow keys moved between tabs; Enter opened the toggle and focus stayed on it.
- **axe-core in the browser** (4.14.1, the WCAG 2.0, 2.1 and 2.2 A and AA rules, scoped to Sherlog's own content, in
  a signed-in Chrome on the published app; results in [`docs/a11y/2026-12-05.json`](docs/a11y/2026-12-05.json)):
  0 violations on the issue panel (27 rules passed), the side glance (2), Apps → Sherlog (21) and the settings page
  (17). Left for a person to check, as axe could not decide: colour contrast on all three pages, links inside text on
  the panel, and a field with more than one label on the settings page. To run it again:
  [`scripts/a11y-live.mjs`](scripts/a11y-live.mjs), which also tries a narrow width.
- **Not done:** listening with a screen reader (VoiceOver or NVDA), dark mode, the narrow width, and a check in CI on
  every push (it needs a signed-in site); and the panel's verdict heading comes before Atlassian's section-message
  headings in a lower level than they use. We claim no WCAG conformance.

## Develop

Node.js 22.23.4+ or 24.22.1+ and the Forge CLI (`npm install -g @forge/cli`).

```bash
npm install
npm test                                            # 4,332 tests, no login
forge login
forge register                                      # gives this copy its own app id
forge variables set --encrypt SHERLOG_PARTNER_KEY   # the key Sherlog's lab trusts, so each site gets its own limits
forge deploy && forge install --site YOUR-SITE.atlassian.net --product jira
```

## License

MIT
