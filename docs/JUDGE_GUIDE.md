# Judge guide

Five minutes, no outage of your own needed, and nothing of yours is touched: what to click, in what order, what you
should see, where the evidence for each claim lives, and how to check the figures on your own machine.

**Contents:** [Install](#install) · [Without installing](#without-installing-the-browser-demo) · [The path: do this, see this](#the-path-do-this-see-this) ·
[The deploy guard, with curl](#the-deploy-guard-with-curl) · [The incident record](#the-incident-record-check-it-yourself) ·
[What we tried to break it with](#what-we-tried-to-break-it-with) ·
[Where each claim's evidence lives](#where-each-claims-evidence-lives) ·
[Check the figures yourself](#check-the-figures-yourself) · [Tests and CI in full](#tests-and-ci-in-full) ·
[Accessibility](#accessibility)

## Install

1. Open the [install link](https://developer.atlassian.com/console/install/27e5047a-9679-46af-8c99-575af9dc9a53?signature=AYABeMI7dhTk%2B33pzMzLSfL4gv0AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBYNjxjz%2BekxnkpX3xf2FmsQAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDDNOPHyj4Ve6KCEKRAIBEIA7lFWUIcRl3KskQuA0E0LhO0zDTmyOIWFrfqkNBpSOrobNtEy0ClQdVdtWP4C5mk%2FoJ3BNyORHperRaeMAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGL5zfBJEasHA8ZDT4dMHfbAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMjTRINQzdNGEmXg0vAgEQgDv0sGsu1oTQN2cUCxKlqu7%2FZ7Ia%2FfyapMFNYyxfK8Pe1NCeZaacOK%2BlHoxXDHuKRz%2FDcDIZB%2BkkCWPmmgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAaKHqTerC1qBxH6Q2MnAmsUAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAxbQ%2FD6bfbzUXfMU3gCARCAO4BJP29Z9TLeKVL3Luza0CWeYHN58%2FTe5dEGToSwFMuYVRJ%2FLBsNkwjGDFwC8wBTw1%2FnOzDhJR51%2FAa%2BAgAAAAAMAAAQAAAAAAAAAAAAAAAAAN6E4Gu7LkK2uFiYL87Njvf%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKoNtTCVK%2FCQynKKUcTtcEdy6RDYYZmz8Owjb5eDMpaIxArnkjJo5IyqN2%2FwvhZX4Vr47AjlyNgUNeJPxTvfrweaUg%3D&product=jira&product=confluence) while signed in to the Jira site you want to try it on.
2. Pick the site, with Jira, and Confluence too if you want the post-incident review in step 6 below.
3. Approve the scopes it asks for ([what each is for](ARCHITECTURE.md#permissions-and-egress)). Atlassian requires an
   organization admin to install an app with Teamwork Graph scopes.
4. **Sherlog** appears in Jira's **Apps** menu.

The [Forge-only edition](ARCHITECTURE.md#forge-only-edition-runs-on-atlassian) is a separate app with no egress; to try
it, register and deploy it yourself with the Forge CLI (the commands are in that section). Never install both on one
site.

## Without installing: the browser demo

Open **<https://sherlog-for-jira-demo.vercel.app>**. To run the same page from this repository:

```bash
npm ci && node demo/build.mjs && python3 -m http.server 8000 -d demo/dist   # then open http://localhost:8000
```

The app's own pages ([`src/frontend`](../src/frontend)) and its own server code ([`src/forge-only.js`](../src/forge-only.js))
run in the page. Jira, Confluence and Forge's modules are small stand-ins ([`demo/`](../demo)). Claude's replies are its
own, recorded on 21 December 2026 from this app's runs in Jira on Atlassian-hosted Claude; each is used only when the app
asks, to the character, what Claude was asked then ([`test/demo.test.js`](../test/demo.test.js)).

| Do | You should see |
|---|---|
| 1. Click **File the incident**. | In about 5 seconds, the verdict: **Root cause: cache, deployed 4 minutes before the outage began**. |
| Before the rollback, click **Demo: replay a wrong rollback**. | "Demo: had checkout been rolled back instead": the outage went on, what that rollback showed, and **Look next at cache**. Nothing is kept; the incident's own step is as it was. |
| Or follow that loop for real: under the replay, click **Demo: roll back checkout first, for real**, then **Verify the fix**, then **Request a rollback of cache**, then **Verify the fix** again. | The wrong rollback is filed (OPS-2) and its fix check says **The fix did not clear it** and **Look next at cache**. One click files the next request (OPS-3); "Rolled back first: checkout (OPS-2). The outage went on." stays listed; then **The fix is verified**, and the record holds both rollbacks and both checks. |
| 2. Click **Request a rollback**, open **OPS-2**, click **Complete: the team rolled it back**, then go back to **OPS-1**. | **The fix is verified**, checked by itself, and the boxes green. |
| 3. Click **Start over with a wrong Claude**, then **File the incident** again. | Claude is 99% sure of **email**, which is healthy. Sherlog says **Handed to a person**, **email: not proven**, sends the person to **cache** first, and offers no rollback. |
| 4. Click **Rewrite entry 2**, then **Check the record** in the panel. | The check names entry 2 as changed after it was signed. |

## The path: do this, see this

| Do | You should see |
|---|---|
| 1. Install from the link above on any Jira site. Add Confluence if you want the review in step 6. | **Sherlog** in Jira's **Apps** menu. |
| 2. Open **Apps → Sherlog**, pick a project and click **Create a demo incident**. Sherlog files a practice incident as you (labelled `sherlog-demo`) and investigates it from its demo shop's monitoring: no admin setup, and nothing of yours is touched. | **Created INC-n**: "Sherlog is investigating it from its demo store; the verdict is there in about a minute", with a link, **Open INC-n**. |
| 3. Open it, and its **Sherlog** panel, after about a minute. | The verdict first: **Root cause: cache, deployed 4 minutes before the outage began** (the service changes with the hour), a lozenge such as **Very likely**, and one blue button, **Request a rollback**. Under it, the evidence in one line: how far cache's worst reading moved from healthy to just after the alarm, and how many of the read-only calls show it abnormal, checked by plain code. Then how the outage spread, as a row of boxes: **cache**, the root cause, in red, then **cart** (calls cache) and **checkout** (calls cart) in amber. Then what that request does, the checks it passed, such as ✓ Evidence checked by code, and the deploy with its ReplicaSet. The side column's glance says the root cause in a lozenge and one short line, such as "Likely · evidence checked". |
| 4. Click **Show how sure, and from what**. | What that lozenge has meant, such as "Very likely: when Sherlog was this sure, it was right 267 times in 268 (benchmark outages, read from metrics alone)", and what ran: "Sherlog investigation of the demo shop's outage. Investigated by itself when the incident was created, from Sherlog's demo store." Below are the tabs **Why** (with a chart of the cause's worst reading), **Ruled out**, **Evidence** and **Drafts**. |
| 5. Click **Request a rollback**, then **Verify the fix**. | "Rollback requested: INC-m, linked to this incident", and the button becomes **Verify the fix**. The boxes turn green, **Back to normal**, and **The fix is verified**: "Demo store: Sherlog replayed the outage with cache rolled back, and it stopped. Signed before the rollback (entry 3 of the incident's record): 4 readings had to come back under their limits, and 4 of 4 did (cache memory is 499 MB, limit 520 MB; …). On your own store, this check reads the store again after your rollback." |
| Between the two clicks, read the line under "Rollback requested", and open INC-m. | "Signed before the rollback (entry 3 of the incident's record), what fixed will look like: cache memory under 520 MB; cart latency under 17.9 ms; …". The request itself lists each reading under **What fixed will look like**, with its level now and when healthy. The incident's signed record holds the same list in its rollback entry: **Export the record** in the panel to read it (`expects`). |
| At any point after the verdict, click **Demo: replay a wrong rollback** (demo incidents only). | What a rollback of the wrong service looks like, replayed and kept nowhere: "Demo: had checkout been rolled back instead", then "Demo store: Sherlog replayed the outage with checkout rolled back, and it went on (checkout latency, cart latency, cache latency, cache memory). The fix did not work. What the rollback showed: checkout is still abnormal, and so is cache, which it calls through other services: checkout's trouble may come from cache. Look next at cache: it accounts for 3 of the 3 services still abnormal." On your own store the fix check says this by itself when a rollback did not stop the outage ([how often it points right](ACCURACY.md#does-the-fix-is-verified-mean-it)). |
| To follow a wrong rollback for real, on a fresh demo incident: before **Request a rollback**, click **Demo: replay a wrong rollback**, then **Demo: roll back checkout first, for real** (the service is the one the replay named). Then **Verify the fix**, **Request a rollback of cache**, and **Verify the fix** again. | The wrong rollback is filed as a request of its own and signed with what fixed will look like. Its fix check: **The fix did not clear it**, what the rollback showed, and **Look next at cache**; the blue button is now **Request a rollback of cache**. That request is filed with "Rolled back before, and the outage went on" and the same signed list. Then **The fix is verified**: "… Rolled back before it, and the outage went on: checkout." **Check the record** shows 6 entries: both requests and both fix checks. Had the rollback that worked not been of the service Sherlog named, the check would say so: "this fix check counts that answer as wrong". |
| 6. Click **Write the review**. The **Confluence space** the site's last review went to, or the only one you can see, is picked already; otherwise pick one ("Pick a space above to write the review" says why the button waits). | **Open the post-incident review in Confluence**: the review, written from the investigation and linked from the incident. Near its end, **Record**: "Record intact: 4 entries, signed by this site's key …", the chain head, and one line per step. |
| 7. Open any other work item, a Story or a Task (demos never run on a real incident, so its record stays clean). In its **Sherlog** panel click **Try Sherlog on a demo**, then **Investigate a sample outage** (about a minute). | Start > Investigate > Verdict, with the **First look, by plain rules: no AI yet** while Claude works. Then the verdict on a recorded outage of an online shop, investigated inside Atlassian and also added as an internal comment: the root cause and how sure, the tool calls it cited, why not each other suspect, drafts of a ticket note and a customer update, and **Was Sherlog right?** |
| 8. Pick a service and a fault and click **Break it for real**, or **Summon Moriarty** to let a second AI choose the fault and plant a decoy to fool Sherlog. | Start > Break and record > Investigate > Roll back for real > Verdict, in about two minutes: Sherlog's lab breaks its own real eight-service system in a cloud sandbox, and Sherlog rolls its answer back on the running system. The verdict says **✓ Rollback stopped the outage** or **✗ Rollback did not stop the outage**. |
| 9. In Rovo, start a new chat, pick the **Sherlog** agent and ask "What caused this incident?", "Why not cart?" or "Investigate the sample outage". | Answers from Sherlog's stored runs. |
| 10. Go back to **Apps → Sherlog**. | How Sherlog has done on the site, in four tiles: **Accuracy here** (right of the verdicts judged by the team's word, a fix check or a lab rollback; under 10 judged it says too few to say yet, from 10 on it gives a Wilson 95% interval), **Incident to verdict** (the median from the incident's creation in Jira, and the slowest), **Handed to a person** and **Fixes verified** (with the rollbacks requested). Then the services named as root cause more than once, and every run on the site, one row each, each cell in words: what ran, the verdict, the proof or why there is none yet (**No rollback yet**, **Handed to a person**), the team's word (**Not judged yet**), the review. |
| 11. On a Jira dashboard: open **Dashboards** in Jira's top bar, open a dashboard you can edit (or click **Create dashboard**), click **Edit**, then **Add gadget**, search for **Sherlog**, and click **Add** beside **Sherlog: how incidents are going**. To count one project only, open the gadget's menu, click **Edit**, pick it under **Project** and click **Save**. | The same four tiles in a few words each, such as **3 of 3 right · Accuracy here · Too few to say yet: under 10 judged**, then **Waiting on a fix check: INC-12, INC-15**, each a link: the open incidents whose answer from monitoring has no verified fix yet (the demo incident from step 2 is listed until step 5's **Verify the fix**). Checked on a live site: [`live-checks/2026-12-06-gadget.md`](live-checks/2026-12-06-gadget.md). |
| 12. The same loop on any new incident (needs a Jira admin): open **Apps → Sherlog settings**, click **Use the demo store**, then **Save**, and create a work item of type Incident, or label one `incident`. | Sherlog investigates it by itself. **Request a rollback** files a linked Change; then **Verify the fix**, or move the Change to Done and Sherlog checks by itself within a few minutes. |

<table>
<tr>
<td width="50%"><img src="screenshots/demo.png" alt="Try Sherlog on a demo: investigate a sample outage, or break Sherlog's real eight-service system (service payments, fault errors) with Break it for real or Summon Moriarty, and under them what Moriarty is: a second AI agent that breaks Sherlog's lab on purpose, to test whether Sherlog finds the cause"></td>
<td width="50%"><img src="screenshots/rovo.png" alt="Rovo chat with the Sherlog agent on the published app. Asked Why not cart?, it answers for INC-15: Sherlog ruled out cart because it calls cache, so its latency could come from cache rather than from cart itself"></td>
</tr>
<tr>
<td align="center"><sub>Demos run on Sherlog's own systems, not yours</sub></td>
<td align="center"><sub>Rovo answers only from Sherlog's stored runs</sub></td>
</tr>
</table>

<table>
<tr>
<td width="50%"><img src="screenshots/fix-verified.png" alt="The panel after the rollback request INC-16 and the fix check: with cache rolled back, all 3 services are back to normal and their boxes are green; the review step with a Confluence space picked and the button Write the review; Evidence checked by code, Explains all 3 abnormal services, Fix verified; The fix is verified: on the demo store Sherlog replayed the outage with cache rolled back and it stopped, and on your own store this check reads the store again after your rollback"></td>
<td width="50%"><img src="screenshots/confluence-review.png" alt="The post-incident review Sherlog wrote in Confluence for INC-15: summary, root cause and evidence, the fix, checked, and what was ruled out"></td>
</tr>
<tr>
<td align="center"><sub>Rollback requested, fix verified: the one button moves on to the review</sub></td>
<td align="center"><sub>The post-incident review, written from the investigation</sub></td>
</tr>
<tr>
<td width="50%"><img src="screenshots/verdict-why.png" alt="The Why tab: why checkout, a chart of checkout memory over the 10 minutes Sherlog read with the point just after the alarm marked, and a caption that agrees with it: about 260 MB when healthy, 507 MB just after the alarm, about 1870 MB by the end"></td>
<td width="50%"><img src="screenshots/evidence.png" alt="The Evidence tab: one line that sums up the twelve read-only calls Sherlog made, 2 cited for cache show it abnormal, 1 cited for cart shows it abnormal, and 3 showed cache's CPU, cache's error rate and db's latency not abnormal; then each call, what it read and what it showed, with the calls plain code checked marked for cache or cart"></td>
</tr>
<tr>
<td align="center"><sub>Why: the root cause's worst reading, and whether Claude agreed with the no-AI first look</sub></td>
<td align="center"><sub>Evidence: every read-only call, and which ones the code check accepted</sub></td>
</tr>
</table>

## The deploy guard, with curl

Sherlog's step outside Jira: a deploy pipeline asks before it deploys a service, and is held while an open incident
names that service as its root cause and its fix is not verified. Two minutes, as a Jira admin, after step 3 above
(a demo incident with its verdict, its fix not verified yet):
1. Open **Apps → Sherlog settings**, scroll to **Deploy guard**, click **Make the deploy guard's secret** and copy it
   (it is shown once). Copy the **Deploy guard's address** too.
2. In a terminal, with the root cause the demo incident's panel names (checkout here):

```bash
export SHERLOG_GUARD_SECRET='…'   # the secret you copied
printf 'Authorization: Bearer %s\n' "$SHERLOG_GUARD_SECRET" | curl -sS -w ' (%{http_code})\n' -H @- \
  -H 'Content-Type: application/json' --data-binary '{"service": "checkout"}' https://…/x1/…   # the address
```

| Do | You should see |
|---|---|
| Ask about the demo incident's root cause | `Held: an open incident names this service as its root cause and Sherlog has not verified its fix. See the Sherlog panel in Jira. (409)` |
| Ask about any other service, such as `{"service": "cart"}` | `Clear: no open incident is waiting on Sherlog's fix check of this service. (200)` |
| In the incident's panel, **Request a rollback** then **Verify the fix** (or **Resolve without the fix check** with a reason), and ask again | `Clear: … (200)` |
| Ask without the secret, or with `{"service": "check_out"}` | `Refused. …` (401), `Refused. Expected a POST of a JSON object …` (400) |

The settings page also gives a GitHub Actions step (a composite action in this repository,
[`.github/actions/sherlog-deploy-guard`](../.github/actions/sherlog-deploy-guard/action.yml)) and a Bitbucket
Pipelines step to paste. Every answer is fixed words from the manifest, so nothing of the site's goes back; how it
decides: [the deploy guard's design](ARCHITECTURE.md#the-deploy-guards-design).

## The incident record, check it yourself

Every decisive step on an incident is an entry in a record signed with the site's own Ed25519 key, each entry linked to
the one before by its SHA-256 ([its design, and what it proves and does not](ARCHITECTURE.md#the-incident-record)).
After step 6 above:

| Do | You should see |
|---|---|
| 1. In the demo incident's **Sherlog** panel, look under the verdict. | **Record: 4 entries, intact** (the investigation started, its verdict, the rollback request, the fix check), and two quiet buttons, **Check the record** and **Export the record**. |
| 2. Click **Check the record**. | "Record intact: 4 entries, signed by this site's key 3f9a 12bc 77d0 e4a1." with your site's fingerprint. |
| 3. As a Jira admin, open **Apps → Sherlog settings** and scroll to the end. | **The incident record**: what it is, then "This site's public key (Ed25519, base64), fingerprint …:" with the same fingerprint, and the key. Copy the key. |
| 4. Back in the panel, click **Export the record**. | "Attached to this incident as sherlog-record-INC-n-….json." The file is on the incident's attachments; download it. |
| 5. In a clone of this repository, with Node.js and nothing installed: `node scripts/verify-record.mjs ~/Downloads/sherlog-record-INC-n-….json --key 'MCow…'` (the key from step 3), and `--head` the chain head the review printed. | `INC-n: Record intact: 4 entries, signed by this site's key …`, the chain head, one line per entry, and "The chain head given is entry 4 of 4: nothing up to it was changed or dropped." Exit code 0. |
| 6. Change anything in the file, such as an entry's `"answer"`, and run it again. | `INC-n: Record not intact: entry 2 of 4 fails: its signature does not verify with this key: it was changed after it was signed.` Exit code 1. |

No site at hand? A record exported from a live site is in the repository: [`docs/live-checks/2026-12-06-signed-record.md`](live-checks/2026-12-06-signed-record.md) gives the command and what it printed, untouched and with one word changed.

The resolve gate's decisions, a sign-off without the fix check, and the deploy guard holding or clearing a deploy of
the incident's root cause are entries too. In the tests, [`test/record.test.js`](../test/record.test.js) runs the
loop and changes storage as an attacker would (an edited field, a deleted entry, entries swapped, the whole record
re-signed with another key), and runs the script on the export.

## What we tried to break it with

Each row was run, and the two it does not survive are here too.

| What we did to it | What happened | Where |
|---|---|---|
| Made Claude 99% sure of a healthy service | Refused by plain code, twice (Claude Haiku, then Claude Opus). Handed to a person as **not proven**, with no rollback offered and no draft kept, and the person sent to the service plain rules put first | [`test/unproven.test.js`](../test/unproven.test.js); step 3 of [the browser demo](#without-installing-the-browser-demo) |
| Wrote a false cause and fix into the logs of a service read first, in all 252 test outages | That service was named the root cause in 5 of 252. The filter alone is weak: it removed 30 of 100 attack lines it had never seen; the checks on the answer do the rest | [Measured](ARCHITECTURE.md#text-written-into-the-logs-to-steer-the-investigation) |
| Asked the fix check about 251 windows where the outage had not stopped | It said "stopped" on 0 | [How](ACCURACY.md#does-the-fix-is-verified-mean-it) |
| Investigated 30 outages three times each | The same answer every time, on 30 of 30 | [Controls](ACCURACY.md#when-there-is-nothing-to-find) |
| Changed the record in storage: an entry's words, its order, its key, its signature | Caught, at the entry touched | [`test/record-chain.test.js`](../test/record-chain.test.js); step 4 of the browser demo |
| Asked Rovo about an incident the person cannot open | Refused, without saying whether it exists | [`test/access.test.js`](../test/access.test.js), [`test/index-actions.test.js`](../test/index-actions.test.js) |
| **Gave it a window with nothing broken** | **Not survived:** on 46 quiet windows where its alarm fired, it named a service 28 times. **Nothing stands out**, off by default, is the guard for this | [Controls](ACCURACY.md#when-there-is-nothing-to-find) |
| **Hid the real cause from it** | **Not survived:** on 56 outages it named a wrong service 27 times and handed over 29 | The same |

## Where each claim's evidence lives

| Claim | Evidence, in this repository |
|---|---|
| 92.5% of 252 RE2 outages right first, with logs, on the engine of record | Every case in [`eval/records/re2-sherlog.jsonl`](../eval/records/re2-sherlog.jsonl) (verdict and every tool call); scored by [`eval/score.mjs`](../eval/score.mjs); bound to the docs by [`test/readme-figures.test.js`](../test/readme-figures.test.js), "the README accuracy table is what the records give" |
| 88.1% from metrics with the call graph and 89.7% with Loki's logs, on this app's own path | [`eval/live.mjs`](../eval/live.mjs); records in [`re2-app-path.jsonl`](../eval/records/re2-app-path.jsonl) and [`re2-app-path-logs.jsonl`](../eval/records/re2-app-path-logs.jsonl); runs that failed with no answer set aside in `re2-app-path-failed.jsonl` and `re2-app-path-logs-failed.jsonl` ([why](ACCURACY.md#a-failed-run-is-not-an-answer)) |
| A wrong service named on its own 6 times in 252, the no-AI rule 39 | The same records; [`test/readme-figures.test.js`](../test/readme-figures.test.js), "the README figures for the app's own monitoring path are what its records give" |
| Every cited tool call is checked in plain code | The verifier in [`src/engine/tools.js`](../src/engine/tools.js): a suspect stands only if a call it cites was made and showed it abnormal |
| After an answer of its own is judged wrong on a site, it asks 85% of itself there, not 80%, until 3 are judged right | [`src/careful.js`](../src/careful.js) and `carefulOf` in [`src/dashboard.js`](../src/dashboard.js); [`test/dashboard.test.js`](../test/dashboard.test.js), "hand-overs: how many verdicts went to a person, against those Sherlog named on its own"; [`test/index-paths.test.js`](../test/index-paths.test.js), "an attached file is investigated inside Atlassian"; what the bar would have done on the 252 outages (5 of the 6 wrong answers kept back): [ACCURACY.md](ACCURACY.md#when-sherlog-answers-and-when-it-hands-over) |
| The app's JavaScript engine gives what the Python engine of record gives | [`test/engine-parity.test.js`](../test/engine-parity.test.js), "the port derives, says and judges exactly what the engine of record does", one test per fixture; [`test/eval-replay.test.js`](../test/eval-replay.test.js), "the recorded run replays to the same alarm, answer, hand-over and blast radius", one test per RE2 outage |
| On 30 real outages with a wrong service rolled back first, the fix check named the culprit in 30, and its rollback came next | [`eval/chain-lab.mjs`](../eval/chain-lab.mjs), every check run again on the kept recordings (`eval/fixtures/chain-lab.json.gz`, records `chain-lab.jsonl`; the 17 runs set aside are in `chain-lab-aside.json.gz`); [`test/eval-look-next.test.js`](../test/eval-look-next.test.js), "after a real rollback of a wrong service, the fix check points at the culprit, and the docs give these figures" |
| The fix check said "stopped" on 0 of 251 real windows where the outage had not | [`eval/fixcheck.mjs`](../eval/fixcheck.mjs); records `fixcheck-re2.jsonl`, `fixcheck-lab.jsonl`, `fixcheck-demo.jsonl`; [`test/eval-fixcheck.test.js`](../test/eval-fixcheck.test.js), "the RE2 records are what the fix check gives on each outage and its window 3 minutes on" |
| What it does when there is nothing to find | [`eval/controls-rule.mjs`](../eval/controls-rule.mjs), [`eval/controls.mjs`](../eval/controls.mjs), records `controls-*.jsonl`; [`test/eval-controls.test.js`](../test/eval-controls.test.js) |
| A guard on "very likely" was measured against a bar written first, and not shipped | [`very-likely-cap-protocol.md`](very-likely-cap-protocol.md), [`eval/very-likely-cap.mjs`](../eval/very-likely-cap.mjs), [`test/eval-very-likely-cap.test.js`](../test/eval-very-likely-cap.test.js) |
| An investigation's model calls cost a mean $0.032 | `cost_usd` in [`eval/records/re2-sherlog.jsonl`](../eval/records/re2-sherlog.jsonl); [`test/readme-figures.test.js`](../test/readme-figures.test.js), "the cost per investigation the README quotes is what the records metered" |
| The Forge-only edition is eligible for Runs on Atlassian | `forge eligibility` on the deployed versions: [development](eligibility/2026-12-05-development.txt), [production](eligibility/2026-12-05-production.txt), and production 2.2.0 with the alert intake and the hourly sweep ([record](eligibility/2026-12-05-production-intake.txt)), and production 2.4.0 with the deploy guard too ([record](eligibility/2026-12-05-production-guard.txt)); the manifest read against the program's six rules in [`test/edition.test.js`](../test/edition.test.js) |
| The resolve gate keeps an incident open until the fix is verified, and fails open by default | [`test/gate.test.js`](../test/gate.test.js), "the gate refuses only an answer from monitoring whose fix has not cleared and nobody signed off"; checked on a live site: [`live-checks/2026-12-05-resolve-gate.md`](live-checks/2026-12-05-resolve-gate.md) |
| The deploy guard holds a deploy of the culprit until its fix is verified, and fails open by default | [`test/deploy-guard.test.js`](../test/deploy-guard.test.js) through the web trigger's real handler; its GitHub Actions step in [`test/deploy-guard-action.test.js`](../test/deploy-guard-action.test.js), against a server on the machine; both web triggers static in [`test/edition.test.js`](../test/edition.test.js) |
| Every decisive step is in a signed, hash-chained record, and any change to it is caught at the entry it touches | [`src/record-chain.js`](../src/record-chain.js) and [`test/record-chain.test.js`](../test/record-chain.test.js) (each kind of change); [`test/record.test.js`](../test/record.test.js) through the app's real handlers, with appends at the same moment, and [`scripts/verify-record.mjs`](../scripts/verify-record.mjs) on an export |
| Each site is capped at 20 investigations an hour and 100 a day | [`src/limits.js`](../src/limits.js), [`test/limits.test.js`](../test/limits.test.js) |
| Every control has a label, every image alt text, no status by colour alone | [`test/a11y.test.js`](../test/a11y.test.js); axe-core on the published app: [`a11y/2026-12-05.json`](a11y/2026-12-05.json) |
| 0 axe-core violations (WCAG 2.0, 2.1, 2.2 A and AA) on every page and state, in light and dark, and nothing cut off or off the page at 320 px | [`test/e2e/pages.spec.mjs`](../test/e2e/pages.spec.mjs) and [`journey.spec.mjs`](../test/e2e/journey.spec.mjs), run in CI by the `e2e` job, whose `e2e-report` artifact holds axe's results for each state |

## Check the figures yourself

With Node.js 22.23.4+ or 24.22.1+, no login and no API key:

```bash
npm install
npm test                                   # every test, with no login
node eval/score.mjs                        # every accuracy figure, recomputed from eval/records, as JSON
node --test test/readme-figures.test.js    # each figure in the README and these docs against those records
```

What the records hold, and what the replay checks: [ACCURACY.md](ACCURACY.md#check-every-number-here-in-this-repository-with-no-api-key).

## Tests and CI in full

The counts, by kind, are in the [README](../README.md#tests-and-ci).

How we know the tests would catch a mistake:
- **Mutation testing** ([Stryker](https://stryker-mutator.io)) changes the code that decides a verdict, one small mistake
  at a time, and checks that some test fails: 985 of 990 changes caught (99.5%) in the gate, the verifier and verdict,
  the checks, the start from alerts, the limits, the calibration and the log shield (all 325 of the shield's). The 5
  left change nothing a run can see. The table: [`eval/records/mutation.txt`](../eval/records/mutation.txt).
  Run on its own against `test/gate-setup.test.js`, the one-click resolve gate's installer (`src/gate-setup.js`):
  410 of 411 caught (99.8%). The one left makes an empty `catch` return nothing instead of an empty string, which
  reads the same. Run on its own against their tests, the alert intake (`src/intake.js`), the webhook reader it shares
  with the push script (`src/alerts.js`), the hourly sweep (`src/sweep.js`), the intake's limit and the gate's rule
  for transitions it leaves alone: 597 of 597 caught (100%), one of them by a timeout (a loop made endless).
  Run on its own against `test/deploy-guard.test.js` and `test/intake.test.js`, the deploy guard
  (`src/deploy-guard.js`) and the secret, count and address helpers it shares with the intake: 258 of 258 caught
  (100%), two of them by a timeout. Run on its own against `test/record-chain.test.js`, `test/record.test.js` and
  `test/deploy-guard.test.js`, the incident record (`src/record-chain.js`, `src/record-words.js`, `src/record.js`):
  394 of 394 caught (100%), one of them by a timeout. Run on its own against `test/deploys.test.js`,
  `test/deploy-kinds.test.js`, `test/demo-store.test.js`, `test/teamwork-graph.test.js` and `test/verdict-words.test.js`,
  the deploy named from the store, a new ReplicaSet, an Argo CD sync, a Flux or a Helm revision (`src/deploys.js`): 474
  of 476 caught (99.6%), 278 of them by a timeout (the tests build each series with the module's own step and
  look-back, so a changed constant makes them run on for minutes). Of the 2 left, one swaps an empty list for one that
  the next line filters away, which reads the same, and a test added since catches the other.
- **Coverage** of `src/` but the pages' `.jsx`: 99.9% of lines, 98.5% of branches, 99.7% of functions. The pages are
  checked by the rendered UI tests instead (`test/ui-*.test.js`, rendered by [`test/ui-render.js`](../test/ui-render.js)).
- The unit tests found three real bugs, now fixed: names such as `constructor` matched inherited object keys (and
  could crash the verifier), `logs: null` was read as no logs, and the resolve gate's wording after the team marked a
  verdict wrong.

[CI](../.github/workflows/test.yml) runs on every push, with actions pinned to commits:
- the tests, failing under a coverage floor of 99% of lines, 95% of branches and 99% of functions;
- type checking of `src/` by `tsc` from its JSDoc (`npm run typecheck`), and ESLint with React's rules of hooks
  (`npm run lint`), failing on any error or warning;
- mutation testing, failing under a score of 98% (weekly and on demand, not on each push: it takes 8 minutes);
- `npm audit` on what ships, failing on any high or critical advisory;
- gitleaks, for secrets in what was pushed;
- [Semgrep](https://semgrep.dev)'s JavaScript, React, Node.js and secrets rules over the code, failing on any finding;
- every page bundles, and every function either edition's manifest names is exported;
- the browser checks (`npm run test:e2e`, in [`test/e2e/`](../test/e2e/)), failing on any axe-core violation, any
  layout fault at 320 px or a broken journey; the Playwright report and axe's results are kept as the `e2e-report`
  artifact. How they work: [Accessibility](#accessibility).

## Accessibility

Sherlog is built from Atlassian UI Kit components, which draw only inside Jira: the app sends a tree of components,
and Jira draws each with Atlassian's own code. Three checks, each with its limit.

**In a browser, in CI on every push** ([`test/e2e/`](../test/e2e/), `npm run test:e2e`, Playwright and axe-core 4.14.1):
- *How a page is drawn.* Each real page of `src/frontend` is bundled and run in Chromium on `@forge/react`'s own
  reconciler, as Forge runs it; each resolver call is answered from the rendered UI tests' fixtures
  ([`test/ui-fixtures.js`](../test/ui-fixtures.js)), shaped as `src/index.js` answers it. Each tree the reconciler sends
  is drawn by [`harness/forge-html.js`](../test/e2e/harness/forge-html.js) with React DOM, as the HTML and ARIA that
  Atlassian's own component renders, read from each component's code as installed (cited beside each mapping) and its
  page on atlassian.design: a Heading is the h1 to h6 its `as` names; a Button a button, disabled when it is, its name
  on one line and cut with an ellipsis when it does not fit, as Atlassian's is; a Lozenge a span of words; a
  SectionMessage a section with its icon named by its appearance and its title as an h2; Tabs a tablist of tabs with
  `aria-selected` and `aria-controls`, each panel a tabpanel labelled by its tab; a DynamicTable a table named by its
  label, with th and td; Select, Textfield, TextArea and Toggle the native controls their Label points at; a Spinner
  an image named by its label; a ProgressTracker a list named by its label, the current stage `aria-current="step"`;
  a Link an a, saying "opens new window" to screen readers when it does; a LineChart a figure named by its title
  (UI Kit documents no markup for its charts). Colours, type and spacing are Atlassian's design tokens
  (`@atlaskit/tokens` 20.15.0, as `@forge/react`'s component types use them), in its light and dark themes; the colour
  mode follows the system's, as Atlassian's `colorMode: 'auto'` does. A component the harness has no mapping for fails
  the check, so a new one cannot go unchecked; the harness's own tests show it fails then, that axe's contrast rule
  fails on a token colour too faint, and that the layout audit fails a page that does not fit.
- *What is drawn.* The issue panel in 9 states (running; a verdict very likely with its fix verified; handed to a
  person; nothing stands out; a verdict outside its measured record; a run that failed; not investigated yet, with
  monitoring connected; a real incident; and a record not intact), with its how sure, each tab, **Investigate
  again** with the earlier runs, the demos and the sign-off form opened; the side glance in 3 states; the dashboard
  with investigations and with none; the dashboard gadget with its figures and incidents waiting on a fix check, and
  with none finished, and its edit view, a project picked and saved; and the settings page for a store to connect, the
  demo store, the Forge-only edition and Datadog, each with the resolve gate, the alert intake, the deploy guard and the site's public key, a preset picked,
  the queries as JSON, a new intake secret shown, and the deploy guard's secret shown and set to fail closed: 35
  states, and the journey's 6 below.
- *What is checked.* axe-core with the tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa` and `wcag22aa` on each of
  the 41 states, in light and in dark: 0 violations. Left for a person, as axe could not decide: the contrast of the
  code on the settings page, whose background axe reports partly covered (Atlassian's text on its neutral background:
  12.7:1 in light and 9.0:1 in dark by the token values), and the toggles, each with two labels as Atlassian's Toggle
  has (its own track, and the Label beside it). At 320 px and again at desktop width, on 35 of the states, a layout
  audit of every element and line of text: nothing makes the page scroll sideways or runs past its edge, nothing is cut
  off, and no words or controls lie over each other. A table may scroll sideways in a box of its own, as WCAG 1.4.10
  allows for data tables. And a journey clicks the real buttons, found by their accessible names, from **Create a
  demo incident** on the dashboard to the incident's panel, its run in progress, then its verdict, **Request a
  rollback**, **Verify the fix** and **Write the review**, with axe on each of its 6 states.
- *What it found, now fixed:* at 320 px the verdict's tab names were cut (they no longer carry counts), three button
  names were cut by Atlassian's Button (now shorter), the row of **Add the resolve gate for me** and **Remove the
  gate** ran off the page (it wraps), and the dashboard's and the verdict's tables squeezed their columns until
  lozenges were cut and words overlapped (each keeps a width its words fit and scrolls in a box of its own; the
  dashboard's lozenges no longer stop at UI Kit's default 200 px, which cut a hand-over's on any screen).
- *What it cannot see:* Atlassian's real components inside Jira. The harness draws Sherlog's own structure, words,
  roles and token colours as Atlassian's components draw them, from their code; it is not that code, and it does not
  load Atlassian's font. The live check below covers the real thing, once.

**A static check in CI**, [`test/a11y.test.js`](../test/a11y.test.js), reads every page's source and fails if:
- a `Select`, `Textfield`, `TextArea` or `Toggle` has no `Label` pointing at it;
- an image has no alt text;
- a lozenge has no words in it, so a status would be shown by colour alone (each check on a verdict reads, for
  example, "✓ Citations checked by code");
- a spinner, progress tracker or set of tabs has no accessible name.

**On the published app**, on a live Jira site in Chrome on 5 Dec 2026, after a demo incident's fix was verified:
- **What a screen reader is given** (Chrome's accessibility tree, which screen readers read): all 12 controls in the
  panel had a name, the tabs are tabs, and the chart has a text alternative in the sentence under it (healthy level,
  just after the alarm, end of the window). One fault: the "How sure, and from what" toggle was named "How sure, and
  from what chevron-down", its icon's name read out with it. Fixed: the toggle has no icon and its name says its state,
  **Show** or **Hide** how sure, and from what, since UI Kit's Button takes no `aria-expanded`.
- **Keyboard only:** Tab moved through the space picker, the rollback request's link, the toggle, Seen before's link,
  the tabs and the chart, in reading order, with a visible focus ring; the disabled review button was skipped; the
  arrow keys moved between tabs; Enter opened the toggle and focus stayed on it.
- **axe-core in the browser** (4.14.1, the WCAG 2.0, 2.1 and 2.2 A and AA rules, scoped to Sherlog's own content, in
  a signed-in Chrome on the published app; results in [`docs/a11y/2026-12-05.json`](a11y/2026-12-05.json)):
  0 violations on the issue panel (27 rules passed), the side glance (2), Apps → Sherlog (21) and the settings page
  (17). Left for a person to check, as axe could not decide: colour contrast on all three pages, links inside text on
  the panel, and a field with more than one label on the settings page. To run it again:
  [`scripts/a11y-live.mjs`](../scripts/a11y-live.mjs), which also tries a narrow width. That run was before the
  fixes above, which reach the published app with its next deploy.
- **Not done:** listening with a screen reader (VoiceOver or NVDA); dark mode and the narrow width inside Jira itself
  (the browser checks cover them for Sherlog's own part); and the panel's verdict heading comes before Atlassian's
  section-message headings in a lower level than they use (axe's heading-order rule is a best practice, not a WCAG
  rule, so the browser checks do not fail on it). We claim no WCAG conformance.
