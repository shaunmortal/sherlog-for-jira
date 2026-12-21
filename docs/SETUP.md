# Set up Sherlog on your own site

The demos need no setup ([JUDGE_GUIDE.md](JUDGE_GUIDE.md)). To run Sherlog on your own incidents, a Jira admin
connects your monitoring here; a store in a private network sends its incidents in instead, through the alert
intake or the push script; the resolve gate, if you want it, keeps incidents open until the fix is verified; and the
deploy guard, if you want it, holds a deploy of the culprit until then. How each part works inside is in
[ARCHITECTURE.md](ARCHITECTURE.md).

**Contents:** [Connect your monitoring](#connect-your-monitoring) · [Or connect Datadog](#or-connect-datadog) · [Limits today](#limits-today) ·
[Store not reachable from the internet?](#store-not-reachable-from-the-internet) ·
[Keep incidents open until the fix is verified](#optional-keep-incidents-open-until-the-fix-is-verified) ·
[Hold the culprit's deploy until then](#optional-hold-the-culprits-deploy-until-the-fix-is-verified)

## Connect your monitoring

<p align="center"><img src="screenshots/settings.png" width="640" alt="Sherlog settings: the store URL, an optional token, and What sends metrics to your store: Kubernetes with cAdvisor and kube-state-metrics, Kubernetes with Istio, OpenTelemetry SDKs sending OTLP, or Custom JSON"></p>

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
- **Checked field by field.** A missing URL, JSON that does not parse, a missing query, a bad `deploy_label` or
  `app_names` is shown beside the field it is about, in words that say what to fix, before anything is sent.
- **Optionally, `calls`: which service calls which.** **Find who calls whom** fills it from your store's own
  service-graph metrics (`traces_service_graph_request_total` from an OpenTelemetry or Tempo service graph, or Istio's
  `istio_requests_total`) for you to read before saving. With none saved, Sherlog looks for them at every run and says
  the graph was found, not given. Without a graph it still finds the service that went wrong, but cannot tell a cause
  from a service it slowed down.
- **The deploy to roll back: what to enable.** After a verdict Sherlog asks the store what changed the named service
  in the 30 minutes before the outage began (or the minute after), and names the change closest to the start. It
  looks for four kinds, each only where your store has its metric, one query each, all at once
  ([`src/deploys.js`](../src/deploys.js)). **Test connection** says which it found, such as "Argo CD sync metrics:
  found. Flux revisions: not found."
  - **A new ReplicaSet** (kube-state-metrics, in kube-prometheus-stack by default): `kube_replicaset_created` of the
    ReplicaSets the service's Deployment owns (`kube_replicaset_owner`). If your Deployments are named otherwise,
    set `deploy_label` to the `kube_replicaset_labels` label that holds the service name, such as
    `label_app_kubernetes_io_name` (kube-state-metrics needs it in `--metric-labels-allowlist`).
  - **An Argo CD sync:** scrape the application controller (`argocd-metrics:8082/metrics`; in the Argo CD Helm chart,
    `controller.metrics.enabled` and `controller.metrics.serviceMonitor.enabled`, both off by default). Sherlog reads
    `argocd_app_sync_total`, "Counter for application sync history", every 30 s over those 30 minutes: Argo CD counts
    a sync once it completes, so a sync is where the count rose. Argo CD's metrics carry no revision
    (`argocd_app_info`'s labels are namespace, name, project, autosync_enabled, repo, dest_server, dest_namespace,
    sync_status, health_status, hydrator_status, operation and phase), so the line names the sync and when, and the
    rollback request points to the Application's history in Argo CD for the revision.
  - **A Flux revision:** Flux's controllers export no revision. Its resource metrics come from kube-state-metrics'
    custom resource state, as in [fluxcd/flux2-monitoring-example](https://github.com/fluxcd/flux2-monitoring-example)
    (`kube-state-metrics-config.yaml`): `gotk_resource_info`, whose `revision` is a Kustomization's last applied
    revision or a HelmRelease's chart version. A revision first seen in those 30 minutes is a new one.
    `gotk_reconcile_condition` is not read: Flux v2.1.0 deprecated it "in favor of the `gotk_resource_info`", and it
    names no revision.
  - **A Helm release revision** (kube-state-metrics' `secrets` collector, on by default): Helm keeps revision N of
    release R in the Secret `sh.helm.release.v1.R.vN`, and `kube_secret_created` says when it was made. No label
    allowlist is needed. A Flux HelmRelease makes these too.
  - **Named otherwise?** An Application, Flux object or release is matched by the service's name. Map yours in the
    queries' JSON, `"app_names": {"checkout": "shop-checkout"}`: the name in `app.kubernetes.io/instance` on the
    service's Deployment, for Argo CD's label tracking and Helm charts alike.
  - **Not seen:** a ConfigMap edited in place. kube-state-metrics' `kube_configmap_created` says when one was made,
    and `kube_configmap_metadata_resource_version` (experimental) moves on any edit, but none says which service reads
    it, so Sherlog does not guess. Nor a rollback to an earlier ReplicaSet, a StatefulSet or DaemonSet, or anything
    outside Kubernetes.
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
  converter places them ([`src/loki.js`](../src/loki.js)). Loki's address is approved in Atlassian's dialog like the
  store's, under its own name. **Test connection** reads the first 3 services' lines of the last 10 minutes and says
  how many, or what Loki answered (its own words for a LogQL it cannot parse). If a run cannot read Loki, or Loki takes
  over 2 minutes, the run goes on from the metrics and the verdict says the logs were not read, and why.
- **Optionally, "Say when nothing stands out"**, off unless you turn it on: a run from your monitoring whose readings
  look like a quiet window's ends as **Nothing stands out**, without asking Claude
  ([how it was measured, and why it is off](ACCURACY.md#nothing-stands-out)). Turn it on only where your incidents' start times
  are exact.

## Or connect Datadog

In **Where your metrics are**, pick **Datadog** instead of a store. Sherlog reads the same four signals of each
service from Datadog's metrics API (`GET /api/v1/query`) into the same 10 minutes of 5-second readings a store gives,
so the investigation, the checks and the fix check are the same ([`src/datadog.js`](../src/datadog.js)).
- **Datadog site:** the one in your Datadog address: `datadoghq.com` for app.datadoghq.com, `us3.datadoghq.com`,
  `us5.datadoghq.com`, `datadoghq.eu`, `ap1.datadoghq.com`, `ap2.datadoghq.com`, `uk1.datadoghq.com`, `ddog-gov.com` or
  `us2.ddog-gov.com`. Sherlog reads `https://api.<site>`, approved in Atlassian's dialog under its own name, so it does
  not replace a store's or Loki's approval.
- **API key and application key.** The API key from Organization Settings, API Keys; an application key from
  Organization Settings, Application Keys. The application key needs one scope, `timeseries_query` (the permission
  Datadog's API names for querying metrics): make a scoped key with only that. Both are kept as Forge secrets, sent
  only to Datadog, in its `DD-API-KEY` and `DD-APPLICATION-KEY` headers, and never sent back to the page, which says
  only that each is saved. Picking a store again, or the demo store, deletes them.
- **Service tag:** `service`, where Unified Service Tagging puts each service's name on its traces and its containers'
  metrics.
- **The four queries,** each a Datadog metric query returning one series per service: `$service` is replaced by the
  service tag, so `by {$service}` groups by it. The defaults read what an APM and Agent setup sends:

  | Reading | Default query |
  |---|---|
  | Latency, ms | `avg:trace.http.request{*} by {$service} * 1000` (APM's latency distribution, in seconds) |
  | Error rate | `default_zero(sum:trace.http.request.errors{*} by {$service}.as_count()) / sum:trace.http.request.hits{*} by {$service}.as_count()` |
  | CPU, % of a core | `sum:container.cpu.usage{*} by {$service} / 10000000` (the Agent's container check, in nanocores) |
  | Memory, MB | `sum:container.memory.usage{*} by {$service} / 1048576` (bytes) |

  `http.request` is a span name: put yours (`servlet.request`, `express.request`, `flask.request`, `rack.request`…),
  and narrow `{*}` to your system, such as `{env:prod}`, since Sherlog reads at most 80 services. `p95:` in place of
  `avg:` reads the 95th percentile; the benchmarks measured mean latency. A service with no error at all in the 10
  minutes has no error series in Datadog, so it is read without an error rate, as a store without that metric is.
  A series with no service tag (a container without Unified Service Tagging) is no service's and is left out.
- **Versions query (optional):** `sum:trace.http.request.hits{*} by {$service,version}.as_count()`, the requests each
  version of each service served. After a verdict Sherlog reads it for the hour before the outage and names a version
  of that service first seen in the last 30 minutes of it: "email started serving version 1.5.0 at 14:03 UTC, 5
  minutes before the outage began (Datadog APM's version tag): roll back that deploy." This is how Datadog's
  own Deployment Tracking tells versions apart: the `version` tag of Unified Service Tagging, "expected to change with
  each new application deployment", and the time a version's traces were first seen. With no `version` tag, or no
  request from the service in the half hour before, it says nothing. Leave the query empty to look for none.
- **Which service calls which (optional):** JSON, each service and the services it calls, as your APM service map
  shows them. Sherlog does not read a call graph from Datadog. Without one it still finds the service that went
  wrong, but cannot tell a cause from a service it slowed down (85.3% against 88.1% with the graph, on the same 252
  outages read from a store: [ACCURACY.md](ACCURACY.md#from-your-monitoring-on-metrics-alone)).
- **Test connection** reads the 10 minutes that ended a minute ago and lists the services by their tag, how many
  services each query found, and names a query that found none. A refusal is said in words: 401 or 403, check both
  keys, that they are from this site, and the application key's `timeseries_query` scope; 400, Datadog's own words
  about the query; 429, when Datadog's rate limit resets; 5xx, try again in a minute.
- **When a run reads it.** Datadog's newest points arrive after a delay, so a run waits until a minute after its 10
  minutes end before reading them (at most a minute), and the fix check and Test connection read the 10 minutes that
  ended a minute ago. Datadog's monitors are not read: a new incident's 10 minutes end when it was created, and the
  panel says so. A run gives up on Datadog when its four queries take over 2 minutes.
- **Cost and rate limits.** Sherlog only reads: it sends Datadog no metric, event or host. A run makes 5 queries
  (the four, then the versions query if there is one), a rollback request 4, a fix check 8, Test connection 4. Datadog rate-limits its query API per
  organization and states the limit in each answer's `X-RateLimit-*` headers rather than publishing one; Sherlog
  does not retry a 429, it says when the limit resets.

## Limits today

- A Prometheus-compatible store or Datadog. From Datadog: its metrics API only (no monitors, service map or logs), and
  service names as Sherlog's engine reads them, lower-case letters, digits and hyphens: a service tagged otherwise is
  refused, by name.
- To be read by Sherlog itself, the store must be reachable from the internet. Otherwise, push its 10 minutes
  ([below](#store-not-reachable-from-the-internet)).
- 2 to 80 services.
- A gap longer than one reading is refused rather than invented. Datadog's points come every 10 to 15 s (APM's trace
  metrics every 10 s, the Agent's checks every 15 s): the 5-second readings between two points are filled with a
  straight line, up to 30 s apart, so a sharp change reads as a ramp over 2 or 3 readings
  ([what that changes](ACCURACY.md#read-from-datadog)).
- The deploy named is a new ReplicaSet, an Argo CD sync, a Flux revision or a Helm release revision, from your
  store's metrics ([what to enable](#connect-your-monitoring)): a rollback to an earlier ReplicaSet, a StatefulSet
  or DaemonSet, a ConfigMap edited in place and anything outside Kubernetes are not seen. Argo CD's sync is named
  without its revision, which its metrics do not carry. Each kind reads at most 50 series of its answer. Clusters are
  not told apart: in a store that holds more than one (Thanos, Mimir, Grafana Cloud), the change named is the newest
  of that name in any of them, so check it is production's before rolling it back.
- From Datadog, the deploy named is a version first seen in the 30 minutes before the outage: a return to a version
  that served in the half hour before it is not seen, nor a deploy that kept its version. Requests with no `version`
  tag are no version: when they are what started, no deploy is named.
- The Teamwork Graph line needs deployments sent to Jira ([how it is matched](ARCHITECTURE.md#teamwork-graph-the-deploy-and-pull-request)). It
  reads 10 work items and the first 25 deployments and pull requests of each, so a deploy whose work item was last
  touched more than a day before it went out, or one opened long after the outage, may be missed. It shows only in the
  panel and the rollback request, as the person looking sees it. It needs no deployment tool in Kubernetes, but
  Bamboo's deployments are not found ("these do not work for Bamboo deployments", Jira's own search).
- Logs from Grafana Loki only, read up to just after the alarm: Claude's logs tool never shows a later line, so none
  is read. At most 500 lines a service and 1,000 in all, each cut to 500 characters; read this way, the 252 RE2
  outages hold at most 373 a service and 612 in all. When Loki's answer for a service comes back full with fewer
  warnings and errors in it than the logs tool shows (12), the verdict says so: the older lines were not read, and a
  level filter in the LogQL brings them back. A log counts as evidence only against the service's healthy minutes
  (two warnings after them, at over twice the healthy rate), so a full answer is held to the healthy minutes that
  were read; when its 500 lines begin after them, the verdict says they are not counted as evidence. No `X-Scope-OrgID` header is sent, so a multi-tenant Loki needs a gateway that sets it (Grafana
  Cloud needs none). The demo store has no logs.

## Store not reachable from the internet?

Sherlog reads a connected store from Atlassian's servers, so a store in a private network cannot be connected. Send
the incident's 10 minutes from inside your network instead. There are two ways in, and the first needs no Jira API
token.

**The alert intake: straight into Forge, with no Jira API token.** Sherlog has a web trigger of its own
([`src/intake.js`](../src/intake.js)). Alertmanager, Grafana alerting or `scripts/push-incident.mjs` POST to it with a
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

**Jira's REST API, with an API token.** [`scripts/push-incident.mjs`](../scripts/push-incident.mjs) also attaches the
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
  [Forge-only edition](ARCHITECTURE.md#forge-only-edition-runs-on-atlassian) is these paths alone, with no egress declared.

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
on in INC: held open until the fix check clears or someone signs off."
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
([`docs/live-checks/2026-12-05-resolve-gate.md`](live-checks/2026-12-05-resolve-gate.md)): Add put Sherlog fix
check on the incident workflow's Cancel, Close and Resolve (the version before Cancel was left alone: on a site gated
by it, **Remove the gate** and add it again to take it off Cancel), and nothing else changed; resolving a demo incident
Sherlog had answered was refused with the words above; after the rollback request and "The fix is verified" it went
through; a second Add answered "already on"; Remove took off only Sherlog's validators. Not tried live: a shared
workflow and Jira's built-in one (refused in the tests), and a team-managed project. If Jira refuses the app (401 or
403), its app user lacks the permission to edit workflows, and the gate is added by hand.

<p align="center"><img src="screenshots/gate-setup.png" width="760" alt="Sherlog settings on a live site: Resolve gate: on for INC, fails open. Sherlog added its fix check to the INC incident management workflow (Cancel, Close, Resolve). The incident project picker, Add the resolve gate for me and Remove the gate, and Resolve gate: seen working on INC-8, just now. It let the transition through."></p>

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

How the gate decides, when it lets a transition through, and its stricter settings (fail closed, separation of
duties): [the resolve gate's design](ARCHITECTURE.md#the-resolve-gates-design).

## Optional: hold the culprit's deploy until the fix is verified

The **deploy guard** carries the resolve gate's rule out of Jira into your deploy pipeline: before a deploy, GitHub
Actions, Bitbucket Pipelines or any script asks Sherlog about the service it deploys, and the step fails while an open
incident names that service as its root cause and its fix is not verified. It is Sherlog's second web trigger
([`src/deploy-guard.js`](../src/deploy-guard.js)): inbound, with a secret of its own, and a static response, so it
adds no scope and no egress, and works the same in the Forge-only edition.

Set it up in **Apps → Sherlog settings**, as a Jira admin, under **Deploy guard**:
1. Click **Make the deploy guard's secret**. Sherlog shows it once, in a warning: copy it then. **Rotate the deploy
   guard's secret** makes a new one, and the old one stops working at once. It is not the alert intake's secret.
2. Keep it in your pipeline's secrets as `SHERLOG_GUARD_SECRET`: a GitHub repository secret, or a secured Bitbucket
   repository variable.
3. Paste the step the page shows, with the **Deploy guard's address** in it, before your deploy, and set `service` to
   the service that job deploys, as Sherlog names it (the name in its verdicts). For GitHub Actions it uses the
   composite action in this repository, [`.github/actions/sherlog-deploy-guard`](../.github/actions/sherlog-deploy-guard/action.yml):

```yaml
- name: Ask Sherlog before deploying
  uses: shaunmortal/sherlog-for-jira/.github/actions/sherlog-deploy-guard@main   # or pin a commit SHA
  with:
    url: https://…/x1/…                         # the deploy guard's address in Sherlog settings
    secret: ${{ secrets.SHERLOG_GUARD_SECRET }}
    service: checkout                            # the service this job deploys
```

For Bitbucket Pipelines, a step before the deploy (`$BITBUCKET_COMMIT` is the commit), and from anywhere else, curl;
both read the secret from the environment and give it to curl on standard input, so it is on no command line:

```yaml
- step:
    name: Ask Sherlog before deploying
    script:
      - |
        status=$(printf 'Authorization: Bearer %s\n' "$SHERLOG_GUARD_SECRET" | curl -sS -o sherlog.txt -w '%{http_code}' -H @- \
          -H 'Content-Type: application/json' --data-binary "{\"service\": \"checkout\", \"commit\": \"$BITBUCKET_COMMIT\"}" \
          https://…/x1/…)
        cat sherlog.txt; echo
        test "$status" = 200
```

```bash
printf 'Authorization: Bearer %s\n' "$SHERLOG_GUARD_SECRET" | curl -sS --fail-with-body -H @- -H 'Content-Type: application/json' \
  --data-binary '{"service": "checkout"}' https://…/x1/…
```

The request is a JSON object: `service` (required, as Sherlog names services: a letter, then letters, digits and
`-`, at most 40, in any case), and optionally `commit` (a commit SHA in hex, 7 to 64 characters) and `environment`
(letters, digits, `.`, `_` or `-`, at most 40). Nothing else is taken. The commit and environment are only logged.

What it answers, always one of these fixed answers (a static response, so nothing of the site's goes back):
- **200, clear:** "Clear: no open incident is waiting on Sherlog's fix check of this service."
- **409, held:** "Held: an open incident names this service as its root cause and Sherlog has not verified its fix.
  See the Sherlog panel in Jira." It holds when a run on the site's newest 300 names the service as its answer from
  monitoring (the resolve gate's rule: a hand-over, a run from a file or one still running holds nothing), its fix check
  has not cleared, nobody has signed off on that run (**Resolve without the fix check** in the panel), and Jira has
  the incident in a status that is not Done-category. So it clears when **Verify the fix** finds the outage stopped,
  when someone signs off, or when the incident is resolved. A demo incident counts as any other: resolve it when you
  are done trying it.
- **200, not checked:** "Not checked: Sherlog could not read its records or Jira just now, so it lets this deploy
  through." **Deploy guard: fail closed** in settings (off unless you turn it on, saved as you switch it) answers
  **503** instead, and holds the deploy. Settings it cannot read are the default, fail open.
- **401** without its secret, **400** for anything but the request above, **413** over 1,000 bytes, **429** past the
  site's 240 requests an hour (counted apart from the alert intake's), **500** if Sherlog itself failed.

The action and the Bitbucket step fail on anything but 200, with Sherlog's words; to make the step advisory, add
`continue-on-error: true` to it. Each decision is logged (`forge logs`), with the incidents that held it, for example
`sherlog deploy guard held checkout, commit 3f2a9c1d, to production: waiting on the fix check of INC-12`.

What it does not do: it does not tell the rollback itself from another deploy of the same service. A rollback that
goes through the same pipeline is held as well, so run it without the step, or sign off in the panel first. Sherlog
keeps no deploy commit, so the commit sent is logged, not matched.
