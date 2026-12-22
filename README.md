<h1 align="center"><a href="https://sherlog-for-jira-demo.vercel.app"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/banner-dark.svg"><img src="docs/media/banner-light.svg" alt="Sherlog for Jira. Three services are red. Only one of them broke. Sherlog names it, shows its evidence, and checks the fix." width="900"></picture></a></h1>
<p align="center"><b>Three services are red. Only one of them broke. Sherlog names it, shows the evidence, checks that the fix worked, and says where to look next when it did not, inside the Jira incident.</b></p>

When a service breaks, the services that call it turn red too. Roll back the wrong one and the outage goes on.
Sherlog reads your monitoring when the incident opens, and has an answer in about a minute.

<p align="center"><a href="https://sherlog-for-jira-demo.vercel.app"><img src="https://img.shields.io/badge/Browser_demo-nothing_to_install-1a2ffb?style=for-the-badge&amp;labelColor=2b2e3a" alt="Try it in your browser, nothing to install" height="36"></a>&nbsp;&nbsp;<a href="https://youtu.be/u92yioaEYp0"><img src="https://img.shields.io/badge/Video-3_minutes-2b2e3a?style=for-the-badge&amp;labelColor=1a2ffb" alt="Watch the video, 3 minutes" height="36"></a>&nbsp;&nbsp;<a href="https://developer.atlassian.com/console/install/27e5047a-9679-46af-8c99-575af9dc9a53?signature=AYABeMI7dhTk%2B33pzMzLSfL4gv0AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBYNjxjz%2BekxnkpX3xf2FmsQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDDNOPHyj4Ve6KCEKRAIBEIA7lFWUIcRl3KskQuA0E0LhO0zDTmyOIWFrfqkNBpSOrobNtEy0ClQdVdtWP4C5mk%2FoJ3BNyORHperRaeMAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGL5zfBJEasHA8ZDT4dMHfbAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMjTRINQzdNGEmXg0vAgEQgDv0sGsu1oTQN2cUCxKlqu7%2FZ7Ia%2FfyapMFNYyxfK8Pe1NCeZaacOK%2BlHoxXDHuKRz%2FDcDIZB%2BkkCWPmmgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAaKHqTerC1qBxH6Q2MnAmsUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxbQ%2FD6bfbzUXfMU3gCARCAO4BJP29Z9TLeKVL3Luza0CWeYHN58%2FTe5dEGToSwFMuYVRJ%2FLBsNkwjGDFwC8wBTw1%2FnOzDhJR51%2FAa%2BAgAAAAAMAAAQAAAAAAAAAAAAAAAAAN6E4Gu7LkK2uFiYL87Njvf%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKoNtTCVK%2FCQynKKUcTtcEdy6RDYYZmz8Owjb5eDMpaIxArnkjJo5IyqN2%2FwvhZX4Vr47AjlyNgUNeJPxTvfrweaUg%3D&product=jira&product=confluence"><img src="https://img.shields.io/badge/Install-Jira_and_Confluence-2b2e3a?style=for-the-badge&amp;labelColor=4b5060" alt="Install on your site: Jira, and Confluence for reviews" height="36"></a><br><br><a href="#tests-and-ci"><img src="https://img.shields.io/badge/tests-4%2C592-1a2ffb" alt="4,592 tests"></a> <a href="#tests-and-ci"><img src="https://img.shields.io/badge/mutation_testing-985_of_990_caught-1a2ffb" alt="Mutation testing: 985 of 990 changes caught"></a> <a href="#accessibility"><img src="https://img.shields.io/badge/axe--core-0_violations-1a2ffb" alt="axe-core: 0 violations"></a> <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2b2e3a" alt="License: MIT"></a></p>
<p align="center"><a href="https://youtu.be/u92yioaEYp0"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/video-thumb-dark.jpg"><img src="docs/media/video-thumb-light.jpg" alt="Play the demo video, 3:02. Its frame shows three services: cache, marked It broke; cart, marked Rolled back; and checkout. Below them: Still down. The wrong service was rolled back." width="900"></picture></a><br><a href="https://youtu.be/u92yioaEYp0"><b>▶&nbsp;Watch the 3-minute demo</b></a></p>

| On 252 benchmark outages, from metrics and the call graph, as this app reads them | True cause ranked first | Named a wrong service on its own |
|---|---:|---:|
| A rule without AI, same inputs | 84.5% | 39 times |
| **Sherlog** | **88.1%** | **6 times** |

Sherlog answered 212 of them on its own and got 206 right; the other 40 it handed to a person, with its first suspect.
The gap in the first column alone could be chance (p = 0.064); the second column is the reason to use it. Beside a plain
Claude agent, published methods and Atlassian's own Incident Command Center: [How it compares](#how-it-compares).

1. **It names the service that broke**, and the deploy to roll back. Plain code checks every reading it cites.
2. **It says why not the others**, or that it is not sure, and hands the incident to a person. Once an answer of its own is judged wrong on your site, it [raises its own bar there](docs/ACCURACY.md#when-sherlog-answers-and-when-it-hands-over).
3. **It files the rollback request**, and signs, before the rollback, what fixed will look like. It never changes your systems.
4. **It checks the fix** by reading the monitoring again. If the outage goes on, it says what the rollback showed and where to look next, and one click requests that rollback.

<p align="center"><img src="docs/media/loop.gif" alt="A 15-second loop from the demo video. The Sherlog panel names the root cause, cache, with the labels Evidence checked by code and Explains all 3 abnormal services. One click files the rollback request. Then the fix check shows cache rolled back, cart and checkout back to normal, and The fix is verified." width="720"><br><sub>From the video: the answer, the rollback request and the fix check. Real runs of the app on a Jira site, with the waits cut</sub></p>

It investigates on Atlassian-hosted Claude, and reads Prometheus-compatible stores or Datadog, with Grafana Loki for logs.

**Contents:** [Try it](#try-it-in-5-minutes) · [The incident loop](#the-incident-loop) ·
[How accurate is it](#how-accurate-is-it) · [How it compares](#how-it-compares) · [Who it is for](#who-it-is-for-and-what-it-costs) ·
[Where your data goes](#where-your-data-goes) · [Forge-only edition](#forge-only-edition-runs-on-atlassian) ·
[Connect your monitoring](#connect-your-monitoring) ·
[Resolve gate](#optional-keep-incidents-open-until-the-fix-is-verified) · [Tests and CI](#tests-and-ci) ·
[Limits](#limits) · [Accessibility](#accessibility) · [Develop](#develop)<br>
**Docs:** [Judge guide](docs/JUDGE_GUIDE.md) · [What we tried to break it with](docs/JUDGE_GUIDE.md#what-we-tried-to-break-it-with) · [Accuracy in full](docs/ACCURACY.md) ·
[Architecture](docs/ARCHITECTURE.md) · [Setup on your own site](docs/SETUP.md)

## Try it in 5 minutes

No outage of your own is needed, and nothing of yours is touched.

<p align="center"><img src="docs/screenshots/verdict.png" width="640" alt="The Sherlog panel on a demo incident on the published app: Root cause: cache, deployed 4 minutes before the outage began; a Very likely lozenge and one button, Request a rollback; the evidence, memory of cache from about 499 MB when healthy to 784 MB just after the alarm, 2 of 12 read-only calls, each checked by plain code; three boxes, cache in red as the root cause, then cart (calls cache) and checkout (calls cart) in amber; what the rollback step does; Evidence checked by code and Explains all 3 abnormal services; the deploy of cache; and Seen before, 4 earlier incidents with cache's memory as the cause"><br><sub>The published app on a Jira site: a demo incident from the demo store, with an earlier incident on the same site that had the same root cause</sub></p>

1. Install from the link above on any Jira site.
2. Open **Apps → Sherlog**, pick a project and click **Create a demo incident**.
3. After about a minute, open the incident and its **Sherlog** panel: **Root cause: cache, deployed 4 minutes before
   the outage began** (the service changes with the hour), what it slowed, and one button, **Request a rollback**.
4. Click **Request a rollback**, then **Verify the fix**, then **Write the review** (in the Confluence space the site
   used last, picked already, or one you pick). **Demo: replay a wrong rollback** shows what Sherlog says when the wrong service is rolled back, and **Demo: roll back … first, for real** follows that loop to the fix.

**Or [in your browser](https://sherlog-for-jira-demo.vercel.app), with nothing to install** ([what to click](docs/JUDGE_GUIDE.md#without-installing-the-browser-demo)): the app's
own code runs in the page, Jira is a stand-in, and Claude's replies are recorded. Make Claude wrong on purpose there, or
change the signed record, and see what Sherlog does.

Every step, what you should see at each, where each claim's evidence lives and how to check the figures yourself:
**[docs/JUDGE_GUIDE.md](docs/JUDGE_GUIDE.md)**.

## The incident loop

An outage starts and an Incident is opened in Jira. Before anyone opens it, Sherlog reads the team's monitoring, and
a Claude agent investigates with read-only tools. The agent must cite the tool calls behind every suspect, and plain
code checks each citation. Sherlog names a root cause only when the model is at least 80% sure of its first suspect
and a tool call it cited for it really showed that service abnormal; otherwise it hands the incident to a person, with its
first suspect. Investigations of the team's own data run **inside Atlassian, on Atlassian-hosted Claude (Forge LLMs)**.

1. **An incident is opened.** Sherlog starts by itself when the work type is Incident or the label is `incident`,
   from your store's earliest firing alert. An alert group sent to Sherlog's alert intake files the incident itself.
   Or click **Investigate from monitoring**.
2. **Investigation.** 10 minutes of your Prometheus-compatible store. A first look by plain rules, with no AI, shows at
   once; Claude Haiku 5.5 answers first, and Claude Opus 5.5 takes over when Haiku's answer does not pass the checks.
3. **Verdict.** The root cause and how sure, the cited tool calls checked in code, why not each other suspect, the
   deploy to roll back and its pull request, and drafts of a ticket note and a customer update: in the panel, an
   internal comment and Rovo. **Seen before** lists earlier incidents on the site with the same root cause, and where a failed rollback pointed.
4. **The team's word.** **Was Sherlog right?** Yes, or no and the real cause.
5. **Rollback request.** A Change linked to the incident, naming the deploy, with what fixed will look like: each abnormal reading and the limit it must come back under, signed in the record before the rollback ([measured](docs/ACCURACY.md#does-the-fix-is-verified-mean-it)). Sherlog changes nothing in your systems.
6. **Fix check.** When the request is marked done, or on **Verify the fix**, Sherlog reads the monitoring again and says
   whether the outage stopped, and how many of the signed readings came back. If not, the rollback is read as an experiment: what it showed, and where to look next (the culprit after [10 of 10 real wrong rollbacks](docs/ACCURACY.md#does-the-fix-is-verified-mean-it), less often on benchmark recordings). One click requests that next rollback (in the lab the culprit was rolled back next, for real, in 9 of those 10: the check said verified after 2 and symptoms stopped after 5); if it is the one that works, Sherlog counts its own first answer as wrong.
7. **Review.** A post-incident review in the Confluence space you pick, linked from the incident.

- **Deploy guard (optional).** Hold the culprit's redeploy until the fix is verified: GitHub Actions or Bitbucket
  Pipelines ask Sherlog first ([how](docs/SETUP.md#optional-hold-the-culprits-deploy-until-the-fix-is-verified)).
- **The record.** Every decisive step is written to a signed, hash-chained record anyone can verify with the site's
  public key ([how](docs/ARCHITECTURE.md#the-incident-record)).
- **Dashboard gadget.** **Sherlog: how incidents are going** on any Jira dashboard: accuracy here, incident to verdict,
  hand-overs, fixes verified, and the open incidents waiting on a fix check, for one project or all
  ([where](docs/JUDGE_GUIDE.md#the-path-do-this-see-this)).

Each step in full, and where it shows: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#the-incident-loop-step-by-step).

<p align="center"><img src="docs/screenshots/incident.png" width="760" alt="The incident page on the published app after the fix: with cache rolled back, all 3 services are back to normal, their boxes green; Evidence checked by code, Explains all 3 abnormal services, Fix verified; links to the review in Confluence and to the rollback request INC-16; The fix is verified; in the side column the Sherlog glance: Root cause: cache, Very likely · evidence checked"></p>
<p align="center"><sub>The whole incident at a glance: the panel, and Sherlog's glance in the side column</sub></p>

<table>
<tr>
<td width="50%"><img src="docs/screenshots/dashboard.png" alt="Apps then Sherlog on the published app: four tiles, accuracy here, incident to verdict, handed to a person and fixes verified, each a figure and what it is out of in words, the services named more than once, a line on the practice runs, then one row per incident with its verdict, proof, whether it was right, and its review"></td>
<td width="50%"><img src="docs/screenshots/rovo.png" alt="Rovo chat with the Sherlog agent on the published app. Asked Why not cart?, it answers for INC-15: Sherlog ruled out cart because it calls cache, so its latency could come from cache rather than from cart itself"></td>
</tr>
<tr>
<td align="center"><sub>Apps → Sherlog: how Sherlog has done on the site, then every run, each cell in words</sub></td>
<td align="center"><sub>Rovo answers only from Sherlog's stored runs</sub></td>
</tr>
</table>

## How accurate is it

Measured on held-out benchmark outages, faults injected into running microservice systems; each test set was held out,
and the dev/test split was frozen before the first live run. CI recomputes every figure here from the committed
records ([`test/readme-figures.test.js`](test/readme-figures.test.js)).

| What was measured | Sherlog | No-AI rule |
|---|---:|---:|
| RCAEval RE2, 252 outages: the true cause ranked first, by the engine of record, with logs | **92.5%** | 82.9% |
| The same 252 as this app reads your monitoring: metrics and the call graph | **88.1%** | 84.5% |
| The same, with Loki's logs | **89.7%** | 84.5% |
| The same, metrics and the call graph: a wrong service named on its own (the rest went to a person) | **6 of 252** | 39 of 252 |
| The fix check: "the outage stopped" when it had not, on real windows (RE2 and real rollbacks) | **0 of 251** | n/a |

- The engine of record is Python; this app runs a JavaScript port of it on Forge LLMs, parity-tested against it and
  checked on every recorded case ([the engine](docs/ARCHITECTURE.md#the-engine)).
- With nothing to find, or the cause outside its view, Claude can still name a service. A verdict whose run read no
  latency or error rate abnormal says it is outside Sherlog's measured record
  ([the controls](docs/ACCURACY.md#when-there-is-nothing-to-find)).
- The fix check errs one way: it never said stopped when the outage had not, but held back after some real fixes, and
  a person then signs off with a reason ([how it was measured](docs/ACCURACY.md#does-the-fix-is-verified-mean-it)).

Four more test sets, the best published methods re-run on the same cases, the runs that failed, the guards measured
and not shipped, and every limit: **[docs/ACCURACY.md](docs/ACCURACY.md)**.

## How it compares

**On the same 252 outages, with logs** ([the records](docs/ACCURACY.md#the-benchmarks)):

| | True cause ranked first |
|---|---:|
| **Sherlog** | **92.5%** |
| The same Claude model as a plain agent, with a code sandbox and the same telemetry | 85.7% |
| Sherlog's own no-AI rule | 82.9% |
| Best of six published methods, re-run on these cases (CIRCA on 168 of them) | 81.0% |

Case by case, Sherlog was right where the plain agent was wrong 22 times, and the reverse 5 times (p = 0.0015).

**Against the tools a team could use instead**, from their public pages on 21 December 2026 ("none found": not on those pages).

| | Sherlog | Atlassian's Incident Command Center | AI SRE agents of Datadog, PagerDuty, incident.io and Dynatrace |
|---|---|---|---|
| Names a likely root cause | Yes, or hands over to a person | Yes: hypotheses marked High, Medium or Low | Yes |
| Shows the evidence for it | Yes | Yes | Yes |
| Checks the model's evidence with something other than the model | Yes: plain code, on every call it cites | None found; the team validates each hypothesis | None found |
| Reads the monitoring again after the rollback, and says whether the outage stopped | Yes | None found | Dynatrace says its auto-remediation validates the fix; none found for the others |
| Publishes how often it is right | Yes, on public data, recomputed by CI | None found | PagerDuty: its own 17 scenarios, one trial each, code private. Datadog: 44% better on an internal benchmark. incident.io: grades each investigation, no overall figure found. Dynatrace: none found |
| Metrics it reads | Prometheus-compatible stores, Datadog | Datadog, New Relic, Dynatrace, SignalFx | The vendor's own, and its integrations |
| Reads the knowledge base and similar past incidents | Only its own earlier verdicts | **Yes** | Varies |
| Needs | Any Jira Cloud site | Jira Service Management Premium or Enterprise; in early access | A contract with that vendor |

Sherlog does one part of an incident, the cause and the proof that its fix worked, and can run beside any of these.
Sources: Atlassian ([overview](https://support.atlassian.com/jira-service-management-cloud/docs/investigate-incidents-with-rovo/), [investigations](https://support.atlassian.com/jira-service-management-cloud/docs/run-an-investigation-in-incident-command-center/), [connectors](https://support.atlassian.com/jira-service-management-cloud/docs/set-up-telemetry-connectors-for-incident-command-center/)) ·
Datadog ([product](https://www.datadoghq.com/product/bits-ai-sre), [benchmark](https://www.datadoghq.com/blog/bits-investigations-cost-speed-accuracy.md)) · [PagerDuty](https://pagerduty.com/resources/ai/learn/sre-agent-benchmark-report) · incident.io ([product](https://incident.io/ai-sre), [grading](https://docs.incident.io/investigations/measuring-accuracy.md)) · [Dynatrace](https://www.dynatrace.com/platform/artificial-intelligence/).

## Who it is for, and what it costs

- **The problem.** In PagerDuty's 2024 survey of 500 IT leaders, a customer-facing incident cost an estimated $4,537 a
  minute and took 175 minutes on average to resolve
  ([PagerDuty](https://www.pagerduty.com/newsroom/study-cost-of-incidents/)). In New Relic's 2025 survey of 1,700
  teams, a high-impact outage cost a median $2 million an hour
  ([New Relic](https://newrelic.com/press-release/20250917)). Both are vendors' surveys of self-reported estimates.
- **Who uses it.** Teams that run incidents in Jira (an Incident work type, Jira Service Management, or a label) and
  keep metrics in a Prometheus-compatible store (Prometheus, Grafana Cloud or Mimir, VictoriaMetrics) or in Datadog. The on-call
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

## Where your data goes

| Run | Where it runs | What leaves Atlassian |
|---|---|---|
| Your monitoring, an attached file, the sample, the demo store (bundled in the app, with its fix check) | Inside Atlassian: Forge functions and Atlassian-hosted Claude | Nothing. Your store or Datadog, and Loki if you add it, are read from Atlassian's servers after your Jira admin approves each address in Atlassian's own dialog. Their tokens and Datadog's keys are Forge secrets and are never sent back to a page |
| Alerts and incidents sent to the alert intake, and deploys asking the deploy guard (web triggers) | Inside Atlassian, as an attached file is | Nothing: the data comes in. Each web trigger answers only with fixed words from the manifest (a static response), never with anything of the site's |
| Drills, Moriarty | Sherlog's lab (`sherlog-jade.vercel.app`), which breaks its own systems | Only the request, with your site's cloud ID so each site gets its own limits. None of your incident data is in it |

- The app keeps a small summary of each run, never the raw telemetry, and stores no account IDs.
- Every Rovo action and every write is first checked against the asking person's own Jira access.
- Log lines worded to steer the investigation (a cause with a fix, an order to the reader) are removed before Claude
  reads them, and the verdict shows **Possible tampering**. Of 100 such lines it was never tuned on, it removed 30,
  with 1 of 100 ordinary lines and 0 of 53 million real ones. Blame worded as an ordinary error gets through; the
  checks on every answer stand behind it ([how](docs/ARCHITECTURE.md#text-written-into-the-logs-to-steer-the-investigation)).
- The full edition reads a store your admin names, which is configurable egress, so it is not eligible for Runs on
  Atlassian. The [Forge-only edition](#forge-only-edition-runs-on-atlassian) is.

What is kept, logs, Teamwork Graph, the scopes and why each is asked for:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#where-your-data-goes).

## Forge-only edition (Runs on Atlassian)

For teams that want nothing to leave Atlassian. [`editions/forge-only`](editions/forge-only/manifest.yml) is Sherlog
with a manifest of its own, registered as a separate app, that fetches nothing over the internet, and
`forge eligibility` reports its production version eligible for Runs on Atlassian, with the alert intake and the deploy
guard (two static web triggers, which the program allows) and the hourly sweep ([record](docs/eligibility/2026-12-05-production-guard.txt)). Both
editions run the same code. Incidents come in through the alert intake: Alertmanager or Grafana alerting POST their
alert groups to its web trigger, and [`scripts/push-incident.mjs`](scripts/push-incident.mjs), run inside your
network, sends each incident's 10 minutes and the 10 minutes after the rollback for the fix check. No Jira API token,
and nothing fetched. It has no lab (no drills, no Moriarty) and reads no store but the demo store. What it drops, how
to deploy it and what is checked:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#forge-only-edition-runs-on-atlassian).

## Connect your monitoring

In **Apps → Sherlog settings**, a Jira admin gives the address and token of a Prometheus-compatible store (Prometheus,
Grafana Mimir, Thanos, VictoriaMetrics or Grafana Cloud), picks what sends it metrics (Kubernetes, Kubernetes with
Istio, OpenTelemetry over OTLP, or queries of your own) and clicks **Test connection**. Optionally: which service calls
which, Grafana Loki for logs, and **Say when nothing stands out**. The deploy a verdict names is a new ReplicaSet, an
Argo CD sync, a Flux revision or a Helm release revision, from the same store wherever it has their metrics
([what to enable](docs/SETUP.md#connect-your-monitoring)). A store in a private network sends its incidents
in instead, to Sherlog's alert intake (a web trigger, no Jira API token) from Alertmanager, Grafana alerting or
[`scripts/push-incident.mjs`](scripts/push-incident.mjs). Every field, the alert intake, the push script and the
limits: [docs/SETUP.md](docs/SETUP.md). Or pick **Datadog**: its site, an API key and an application key that may query
timeseries, and four metric queries filled in for APM and the Agent ([how](docs/SETUP.md#or-connect-datadog)).

## Optional: keep incidents open until the fix is verified

The **Sherlog fix check** workflow validator stops an incident from being resolved while Sherlog's answer from
monitoring waits on its fix check, unless a person signs off with a reason. It is off until a Jira admin adds it:
**Add the resolve gate for me** in settings does it in one click, on the incident project's workflows only, and
**Remove the gate** takes off only what Sherlog added. By default it fails open. How to add it and what a person sees:
[docs/SETUP.md](docs/SETUP.md#optional-keep-incidents-open-until-the-fix-is-verified); how it decides:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#the-resolve-gates-design).

## Tests and CI

**1,456 tests written by hand** (1,229 unit and integration, 139 rendered UI, 88 properties), **beside 3,136 recorded
cases** each checked against the Python engine of record. `npm test` runs all 4,592 with no login: 4,590 pass, and 2 are marked todo because they record two known gaps in how the port prints Python
values (`1e-05`, and escapes beyond ASCII), which no recorded case reaches.

| Kind | Tests | What each one checks |
|---|---:|---|
| Unit and integration | 1,229 | One behaviour each, written by hand: every branch, refusal and boundary of the engine port, the store reads (the deploy named from kube-state-metrics, Argo CD, Flux and Helm, in the store's own answer shapes), the Datadog reads (its answers in the shape its API documents) and the Forge glue (with Forge mocked), the resolve gate's installer against a fake Jira answering its workflow endpoints, the alert intake and the deploy guard as Forge hands a web trigger its requests, the deploy guard's GitHub Actions step against a server on the machine, the hourly sweep over Forge's storage, as it pages and batches, and the incident record: its chain and signatures, each kind of tampering, appends at the same moment, the verify script on an export, and the browser demo's server side on every bundled outage |
| Rendered UI | 139 | A page or component rendered by `@forge/react`'s own reconciler outside Jira, each resolver answered as `src/index.js` answers it: what a person sees (headings, buttons, lozenges, tabs, messages) and what their clicks send, for a verdict, a hand-over, a run where nothing stood out, a verdict outside its measured record, a hand-over when Claude Opus could not be reached, a run in progress, an error, the loop's next steps, how the outage spread, the deploy and pull request from Teamwork Graph, the sign-off, the incidents seen before, a demo incident, the dashboard's figures and rows, the dashboard gadget's figures, its incidents waiting on a fix check and its edit view's project, the settings page's "nothing stands out", resolve gate, Loki and Datadog fields, the kinds of change Test connection found, **Add the resolve gate for me** and its line in the glance, the glance's line for a verdict outside its record, the review's space picker, the alert intake's address, secret and Alertmanager receiver, the deploy guard's address, secret, fail-closed switch and steps to paste, the incident record's line, check and export and the site's public key, and the Forge-only edition's panel and settings page |
| Properties ([fast-check](https://github.com/dubzzz/fast-check)) | 88 | A rule that must hold for any input, tried on 100 fresh random cases per run: the verifier, the blast radius, the hand-over rule, the resolve gate, the limits, the start from alerts, the calibration, the words a person reads |
| Recorded cases, each against the Python engine of record | 3,136 | One real recorded case per test, named after it: the 252 RCAEval RE2 outages (each run replayed, plus its alarm tick and both whole no-AI rankings), the 81 held-out RE3 outages (the same), and the simulator's 176 outages and 1,100 recorded investigations. No case differs |

- **Mutation testing** ([Stryker](https://stryker-mutator.io)) on the code that decides a verdict, the log shield
  included, catches 99.5% of the changes it makes (985 of 990, [`eval/records/mutation.txt`](eval/records/mutation.txt)); CI fails
  under 98%.
- **Browser checks** (`npm run test:e2e`, [Playwright](https://playwright.dev), counted apart from `npm test`): 34
  tests, each run in light and in dark, so 68 runs. axe-core on every page and state, a layout audit at 320 px, and
  the loop from a demo incident to its review clicked through, there and in the browser demo ([Accessibility](#accessibility)).
- [CI](.github/workflows/test.yml) runs on every push: the tests under a coverage floor, `tsc` type checking, ESLint,
  the browser checks, `npm audit`, gitleaks and Semgrep; mutation testing weekly and on demand. In full: [docs/JUDGE_GUIDE.md](docs/JUDGE_GUIDE.md#tests-and-ci-in-full).

## Limits

- These are benchmark numbers, not numbers from your systems. **Was Sherlog right?** and the fix checks record how it
  does on yours, in the dashboard's **Accuracy here** ([every limit of the figures](docs/ACCURACY.md#limits-of-the-benchmark-figures)).
- A Prometheus-compatible store or Datadog (accuracy measured on the Prometheus path only), 2 to 80 services, and logs from Grafana Loki only
  ([every limit of the store reads](docs/SETUP.md#limits-today)).
- The deploy named is a new ReplicaSet, an Argo CD sync (without its revision, which Argo CD's metrics do not carry), a
  Flux or Helm revision, or a production deploy that Bitbucket, GitHub or GitLab sends to Jira; a rollback to an
  earlier ReplicaSet, a ConfigMap edited in place and anything outside Kubernetes are not seen. From Datadog, it is a
  version of the service first seen just before the outage (Datadog APM's `version` tag).
- **Nothing stands out**, the guard for a window with nothing to find, is off unless an admin turns it on: it is
  precise only where incidents' start times are exact ([why](docs/ACCURACY.md#nothing-stands-out)).

## Accessibility

Built from Atlassian UI Kit components. On every push CI draws each page and state of Sherlog in a browser, as the HTML
and ARIA Atlassian's components render, and runs axe-core on it (WCAG 2.0, 2.1 and 2.2, A and AA): 41 states and the
browser demo, 0 violations, in light and in dark. At 320 px wide nothing scrolls the page sideways, is cut off or
overlaps, and a journey clicks from **Create a demo incident** to **Write the review**. On the published app inside Jira,
axe-core found 0 violations on 5 Dec 2026. We claim no WCAG conformance. What was checked by hand, and what these checks
cannot see: [docs/JUDGE_GUIDE.md](docs/JUDGE_GUIDE.md#accessibility).

## Develop

Node.js 22.23.4+ or 24.22.1+ and the Forge CLI (`npm install -g @forge/cli`).

```bash
npm install
npm test                                            # 4,592 tests, no login
npx playwright install chromium && npm run test:e2e # the browser checks: axe-core, light and dark, 320 px
forge login
forge register                                      # gives this copy its own app id
forge variables set --encrypt SHERLOG_PARTNER_KEY   # the key Sherlog's lab trusts, so each site gets its own limits
forge deploy && forge install --site YOUR-SITE.atlassian.net --product jira
```

## License

MIT
