// Push an incident's 10 minutes of metrics to Jira from inside your network, for a Prometheus-compatible store that
// Atlassian's servers cannot reach. It reads the store from where it runs, builds the sherlog-incident/1 document with
// the app's own code (src/run.js readStore over src/engine/prometheus.js fetchDocument, and with no `calls` given the
// call graph from the store's service-graph metrics, as a run does), checks it with the app's own readDoc, and then
// writes it to a file, attaches it to a work item, or sends it to the app's alert intake (its web trigger, with the
// secret made in Sherlog settings and no Jira API token: src/intake.js attaches it as the app). The app investigates
// an attached sherlog-incident/1 file by itself, inside Atlassian, and fetches nothing for it. After the team's
// rollback, the 10 minutes to now are sent the same way as an after-window (src/auto.js), and the app checks the fix
// from them. Node 24, no dependencies, no npm install:
//
//   npm run push-incident -- --store URL (--config FILE | --preset ID [--label L]) [--at TIME] --out FILE
//   npm run push-incident -- --store URL … --issue KEY                  attach to a work item
//   npm run push-incident -- --store URL … --project KEY [--summary S]  file an incident, then attach
//   npm run push-incident -- --store URL … --after --issue KEY          after the rollback: the 10 minutes to now
//   npm run push-incident -- --store URL … --project KEY --serve PORT   an Alertmanager webhook receiver, which also
//                                                                       pushes the after-window when the rollback is done
//   npm run push-incident -- --store URL … --to-webtrigger URL [--issue KEY | --after --issue KEY | --summary S]
//                                                                       the same, through the app's alert intake
//
// Environment: STORE_TOKEN (the store's token as the app's settings take it: user:password for Basic auth, else a
// bearer token); JIRA_SITE, JIRA_EMAIL and JIRA_API_TOKEN for Jira; SHERLOG_INTAKE_SECRET with --to-webtrigger;
// WEBHOOK_TOKEN, with --serve, the bearer token Alertmanager must send. No secret is ever printed, and none is taken as
// an argument (arguments show in `ps`).
import { timingSafeEqual } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { MAX_NOTE_CHARS, MAX_SUMMARY_CHARS, adf, alertText, clipped as oneLine, firingOf, incidentType, utc } from '../src/alerts.js';
import { MAX_ATTACHMENT_BYTES, afterWindow, readAfterWindow } from '../src/auto.js';
import { findGraph, withGraph } from '../src/callgraph.js';
import { isProjectKey } from '../src/demo.js';
import { TICK_SECONDS, WINDOW_TICKS, checkCalls, readDoc } from '../src/engine/incident.js';
import { PRESETS, withPreset } from '../src/presets.js';
import { incidentInSummary, isDoneStatus } from '../src/rollback.js';
import { readStore } from '../src/run.js';
import { authHeader, cleanConfig } from '../src/settings.js';

// The 10 minutes read: 5 before the outage started, which set what normal is, and 5 after it, ending no later than
// now (the app's own rule for a run given its start, src/settings.js windowEnd). An alert's startsAt is when it began
// firing, after its `for:` duration, so the outage began up to that long before: a `for:` past a few minutes eats into
// the healthy 5, and `--at` (the real start) is then the better choice.
const HALF_WINDOW_SECONDS = 5 * 60;
const MAX_ANSWER_CHARS = 5_000_000; // one store answer, as the app allows one (src/index.js)
const MAX_WEBHOOK_BYTES = 1_000_000;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-[1-9]\d*$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']); // the only hosts Jira may be reached over plain http
const TOKEN_PAGE = 'https://id.atlassian.com/manage-profile/security/api-tokens';
// --serve asks Jira this often whether the rollback request of an incident it filed is done (--poll), and stops
// asking about an incident after a week
const POLL_SECONDS = 120;
const WATCH_MS = 7 * 24 * 3600 * 1000;

const USAGE = `Push an incident's 10 minutes of metrics from a store Atlassian cannot reach, for Sherlog for Jira.

  --store URL        your Prometheus-compatible store's base URL, as reached from here (http://prometheus:9090)
  --config FILE      the app's settings JSON: queries, service_label, and optionally calls, rename, deploy_label
  --preset ID        ${PRESETS.map((p) => p.id).join(', ')} (with --config, the file then adds calls and rename)
  --label LABEL      with --preset opentelemetry: the label holding service.name (default job)
  --at TIME          when the outage started (ISO 8601 or unix seconds); default now
then one of:
  --out FILE         write the sherlog-incident/1 file
  --issue KEY        attach it to that work item
  --project KEY      file an Incident (or a Task labelled incident) there and attach it; --summary sets its title
  --after --issue KEY          after the rollback: attach the 10 minutes to now, and Sherlog checks the fix of KEY
  --project KEY --serve PORT   receive Alertmanager webhooks: one incident per firing alert group; when the rollback
                               request Sherlog filed for one is done, attach the 10 minutes after it
  --poll SECONDS     with --serve: how often Jira is asked whether a rollback request is done (default ${POLL_SECONDS})
or, with no Jira API token, through the app's alert intake (its address in Sherlog settings):
  --to-webtrigger URL          with --issue KEY, for that work item; with --after --issue KEY, the 10 minutes after the
                               rollback; with neither, a new incident in the project picked there (--summary sets its title)

Environment: STORE_TOKEN; JIRA_SITE, JIRA_EMAIL, JIRA_API_TOKEN (${TOKEN_PAGE}); WEBHOOK_TOKEN with --serve;
SHERLOG_INTAKE_SECRET with --to-webtrigger.`;

const OPTIONS = {
  store: { type: 'string' }, config: { type: 'string' }, preset: { type: 'string' }, label: { type: 'string' },
  at: { type: 'string' }, out: { type: 'string' }, issue: { type: 'string' }, project: { type: 'string' },
  summary: { type: 'string' }, serve: { type: 'string' }, after: { type: 'boolean' }, poll: { type: 'string' },
  'to-webtrigger': { type: 'string' },
  help: { type: 'boolean', short: 'h' },
};

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const failed = (status, message) => Object.assign(new Error(message), { status });

// --- what to read, and where from -----------------------------------------------------------------------------

function storeUrlOf(raw) {
  const url = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/@]+(\/\S*)?$/.test(url)) {
    throw new Error('--store must be the http:// or https:// base URL of your store\'s Prometheus API, as reached from here, '
      + 'such as http://prometheus:9090, with no user name or password in it (put a token in STORE_TOKEN)');
  }
  return url;
}

/** The settings' config, from --config and --preset, checked as the settings page checks it. */
async function configOf({ config, preset, label }) {
  if (!config && !preset) throw new Error(`give --config (your settings JSON) or --preset (${PRESETS.map((p) => p.id).join(', ')})`);
  let raw = {};
  if (config) {
    try {
      raw = JSON.parse(await readFile(config, 'utf8'));
    } catch (err) {
      throw new Error(`could not read --config ${config}: ${err.code === 'ENOENT' ? 'no such file' : err.message}`, { cause: err });
    }
    if (!isObject(raw)) throw new Error(`--config ${config} must hold a JSON object, as the settings page's JSON is`);
  }
  const chosen = preset && PRESETS.find((p) => p.id === preset);
  if (preset && !chosen) throw new Error(`--preset must be one of ${PRESETS.map((p) => p.id).join(', ')}`);
  if (label !== undefined && !chosen?.choose) throw new Error('--label goes with --preset opentelemetry only; elsewhere set service_label in --config');
  try {
    const clean = cleanConfig(chosen ? withPreset(raw, preset, label) : raw);
    if (clean.calls != null) checkCalls(clean.calls);
    if (clean.rename != null && !(isObject(clean.rename) && Object.values(clean.rename).every((v) => typeof v === 'string'))) {
      throw new Error('"rename" must map the store\'s names to yours, such as {"checkout-v2": "checkout"}');
    }
    return clean;
  } catch (err) {
    throw new Error(`config: ${err.message}`, { cause: err });
  }
}

/** When the outage started, in unix seconds: --at, else now. */
function startOf(at, now) {
  if (at === undefined) return now;
  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos -- anchored, no nested repeat: linear in the input
  const t = /^\d+(\.\d+)?$/.test(at) ? Number(at) : Date.parse(at) / 1000;
  if (!Number.isFinite(t)) throw new Error('--at must be when the outage started, as an ISO 8601 time such as 2026-12-05T09:30:00Z, or unix seconds');
  if (t > now + 60) throw new Error('--at is in the future: give the time the outage started');
  return t;
}

const endFor = (started, now) => Math.min(started + HALF_WINDOW_SECONDS, now);

/** A refused query's reason, as Prometheus gives it ({"status": "error", "error": "…"}), for the person to fix it. */
function storeReason(text) {
  try {
    const { error } = JSON.parse(text);
    return typeof error === 'string' ? `: ${oneLine(error, MAX_NOTE_CHARS)}` : '';
  } catch {
    return '';
  }
}

/** GET one URL from the store, as the app does (src/index.js storeGet), with STORE_TOKEN when it is set. */
const storeGet = (token) => async (url) => {
  let res;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json', ...authHeader(token) } });
  } catch (err) {
    throw new Error(`could not reach the store at ${new URL(url).origin} (${err.cause?.message ?? err.message}); `
      + 'run this where the store is reachable, and check --store', { cause: err });
  }
  const text = await res.text();
  if (!res.ok) throw new Error(`the store answered ${res.status}${[401, 403].includes(res.status) ? ': check STORE_TOKEN' : storeReason(text)}`);
  if (text.length > MAX_ANSWER_CHARS) throw new Error("the store's answer is too large for one 10-minute window: narrow the queries");
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('the store did not answer with JSON: give the base URL of its Prometheus API, such as http://prometheus:9090');
  }
};

/** The document the app builds from a store it can reach (src/run.js runStore): read by its own readStore, with the
    call graph the store's service-graph metrics hold when the config gives none. Best effort, as there. */
async function documentOf(store, end, get) {
  const doc = await readStore(store, end, get);
  if (store.config.calls) return doc;
  const found = await findGraph(store.url, Object.keys(doc.series), end, get, store.config.rename).catch(() => null);
  return found?.calls ? withGraph(doc, found.calls) : doc;
}

/** The file the app will read: under its attachment limit, and accepted by its own readers. With `incident`, the
    after-window of that incident: the 10 minutes after its rollback, from which the app checks the fix. */
function fileOf(doc, end, incident = null) {
  const sent = incident ? afterWindow(doc, incident) : doc;
  const text = JSON.stringify(sent);
  const bytes = Buffer.byteLength(text);
  if (bytes > MAX_ATTACHMENT_BYTES) {
    throw new Error(`the document is ${bytes.toLocaleString('en-US')} bytes, over the ${MAX_ATTACHMENT_BYTES.toLocaleString('en-US')} `
      + 'the app reads from an attachment: narrow the queries to the services of one system (2 to 80), for example with a namespace="…" matcher');
  }
  let inc;
  try {
    const read = incident ? readAfterWindow(sent) : { doc };
    if (read.error) throw new Error(read.error);
    inc = readDoc(read.doc);
  } catch (err) {
    throw new Error(`the app would refuse this document: ${err.message}`, { cause: err });
  }
  if (inc.alarm === null && !incident) console.error('Note: no alarm fires in these 10 minutes, so Sherlog will find nothing to investigate in them (is the start time right?).');
  const alarm = inc.alarm === null ? 'no alarm' : `alarm at ${utc(end - (WINDOW_TICKS - 1 - inc.alarm) * TICK_SECONDS)}`;
  const name = `sherlog-${incident ? 'after' : 'incident'}-${new Date(end * 1000).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z.json`;
  return { text, name, about: `${inc.services.length} services, the 10 minutes to ${utc(end)}, ${alarm}` };
}

// --- Jira, as the account in JIRA_EMAIL -----------------------------------------------------------------------

/** An https:// address, or http:// on this machine, with no user name or password in it; null for anything else. */
function siteOf(raw) {
  let site = null;
  try {
    site = new URL(String(raw).trim());
  } catch { /* refused below */ }
  return site && !site.username && !site.password && (site.protocol === 'https:' || (site.protocol === 'http:' && LOOPBACK.has(site.hostname))) ? site : null;
}

function jiraOf(env) {
  const missing = ['JIRA_SITE', 'JIRA_EMAIL', 'JIRA_API_TOKEN'].filter((k) => !env[k]?.trim());
  if (missing.length) {
    throw new Error(`set ${missing.join(', ')} in the environment to send it to Jira (an API token is made at ${TOKEN_PAGE}), or write a file with --out`);
  }
  const site = siteOf(env.JIRA_SITE);
  if (!site) throw new Error("JIRA_SITE must be your site's https:// address, such as https://your-team.atlassian.net");
  if (!env.JIRA_EMAIL.includes('@')) throw new Error('JIRA_EMAIL must be the email of the Atlassian account the API token belongs to');
  return { site: site.origin, auth: `Basic ${Buffer.from(`${env.JIRA_EMAIL.trim()}:${env.JIRA_API_TOKEN.trim()}`).toString('base64')}` };
}

function refusal(status, said, needs) {
  const list = Array.isArray(said?.errorMessages) ? said.errorMessages : [];
  const words = [...list, ...Object.values(isObject(said?.errors) ? said.errors : {})].map(String).join(' ');
  if (status === 401) return 'check JIRA_EMAIL and JIRA_API_TOKEN: the token must be an API token of that account';
  if (status === 403) return `the account in JIRA_EMAIL needs the ${needs} permission there${words ? ` (${words})` : ''}`;
  if (status === 404) return 'not found, or the account in JIRA_EMAIL cannot see it';
  return words || 'no reason given';
}

/** One Jira REST call. `what` and `needs` (the Jira permission) word a refusal; the token is never in a message. */
async function jiraCall(jira, method, path, { json, form, what, needs }) {
  const headers = { Authorization: jira.auth, Accept: 'application/json',
    ...(json ? { 'Content-Type': 'application/json' } : {}), ...(form ? { 'X-Atlassian-Token': 'no-check' } : {}) };
  let res;
  try {
    res = await fetch(`${jira.site}${path}`, { method, headers, body: json ? JSON.stringify(json) : form });
  } catch (err) {
    throw new Error(`could not reach Jira at ${jira.site} (${err.cause?.message ?? err.message})`, { cause: err });
  }
  const said = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Jira refused ${what} (${res.status}): ${refusal(res.status, said, needs)}`);
  return said;
}

/** Attach the file: the app's attachment trigger then investigates it by itself. */
function attach(jira, key, file) {
  const form = new FormData();
  form.append('file', new Blob([file.text], { type: 'application/json' }), file.name);
  return jiraCall(jira, 'POST', `/rest/api/3/issue/${encodeURIComponent(key)}/attachments`,
    { form, what: `the attachment on ${key}`, needs: 'Create attachments' });
}

/** File an incident in `project`: {key, type}. */
async function createIncident(jira, project, summary, lines) {
  const meta = await jiraCall(jira, 'GET', `/rest/api/3/issue/createmeta/${encodeURIComponent(project)}/issuetypes`,
    { what: `the work types of ${project}`, needs: 'Browse projects' });
  const types = Array.isArray(meta.issueTypes) ? meta.issueTypes : [];
  const file = async (pick) => ({ ...(await jiraCall(jira, 'POST', '/rest/api/3/issue', {
    json: { fields: { project: { key: project }, issuetype: { id: pick.type.id }, summary, labels: pick.labels, description: adf(lines) } },
    what: `a new work item in ${project}`, needs: 'Create work items',
  })), type: pick.type.name });
  const pick = incidentType(types, false);
  if (!pick) throw new Error(`the account in JIRA_EMAIL can create no work type in ${project} but sub-tasks; pick another --project`);
  try {
    return await file(pick);
  } catch (err) {
    // an Incident with required fields of its own: a Task labelled incident, as the app's demo incident does
    const plain = /incident/i.test(pick.type.name) && incidentType(types, true);
    if (!plain) throw err;
    console.error(`${pick.type.name} was refused (${err.message}), so it is filed as a ${plain.type.name} labelled incident.`);
    return file(plain);
  }
}

/** After the rollback: the 10 minutes to now (to the second), as the after-window of the incident `key`. */
async function afterFileOf(store, get, key) {
  const end = Math.floor(Date.now() / 1000);
  return fileOf(await documentOf(store, end, get), end, key);
}

/** The after-window, attached to the incident `key`. */
async function pushAfter(jira, store, get, key) {
  const file = await afterFileOf(store, get, key);
  await attach(jira, key, file);
  return file;
}

// --- the app's alert intake: its web trigger, with the secret made in Sherlog settings ---------------------------

function intakeOf(raw, env) {
  const url = siteOf(raw);
  if (!url) throw new Error("--to-webtrigger must be the alert intake's https:// address, from Sherlog settings (Alert intake)");
  const secret = env.SHERLOG_INTAKE_SECRET?.trim();
  if (!secret) throw new Error('set SHERLOG_INTAKE_SECRET in the environment to the secret made in Sherlog settings (Alert intake)');
  return { url, secret };
}

/** POST the file to the intake: `issue` for that work item, else a new incident titled `summary` (the app's own
    title without one); an after-window names its incident itself. The intake answers 202, or says why not. */
async function sendToIntake({ url, secret }, file, { issue, summary }) {
  const to = new URL(url);
  if (issue) to.searchParams.set('issue', issue);
  if (summary) to.searchParams.set('summary', summary);
  let res;
  try {
    res = await fetch(to, { method: 'POST', headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' }, body: file.text });
  } catch (err) {
    throw new Error(`could not reach the alert intake at ${to.origin} (${err.cause?.message ?? err.message})`, { cause: err });
  }
  if (res.status !== 202) throw new Error(`the alert intake answered ${res.status}: ${oneLine(await res.text(), MAX_NOTE_CHARS)}`);
}

async function toIntake(intake, opts, store, get, end) {
  const intakeLine = "to Sherlog's alert intake";
  if (opts.after) {
    const file = await afterFileOf(store, get, opts.issue);
    await sendToIntake(intake, file, {});
    return console.log(`Sent ${file.name} (${file.about}) ${intakeLine}, the 10 minutes after the rollback: Sherlog checks the fix of ${opts.issue} by itself.`);
  }
  const file = fileOf(await documentOf(store, end, get), end);
  await sendToIntake(intake, file, { issue: opts.issue, summary: opts.summary });
  return console.log(`Sent ${file.name} (${file.about}) ${intakeLine}: ${opts.issue ? `it is attached to ${opts.issue} and investigated`
    : 'it files an incident in the project picked in Sherlog settings, and investigates it'} by itself.`);
}

const readLine = (file) => `Sherlog for Jira investigates the attached ${file.name} by itself, inside Atlassian: ${file.about}, `
  + 'read from your monitoring inside your network.';

// --- Alertmanager (its payload read by src/alerts.js, as the app's alert intake reads it) ------------------------

async function bodyOf(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_WEBHOOK_BYTES) throw failed(413, `the payload is over ${MAX_WEBHOOK_BYTES} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const sameSecret = (given, expected) => {
  const [a, b] = [Buffer.from(String(given ?? '')), Buffer.from(expected)];
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Alertmanager's webhook receiver: one incident per alert group, while it fires. A repeat notification of a group
    already filed (new alerts joining it, or the repeat interval) files nothing; its resolved notification forgets
    it, so the group's next outage is a new incident. Answers 4xx for a payload Alertmanager should not resend, 5xx
    (which it retries) when the store or Jira failed. */
function serve(port, { project, store, get, jira, secret, pollMs }) {
  // ponytail: kept in memory and handled one at a time. A restart forgets which groups were filed, and a group whose
  // resolved notice never comes (send_resolved: false) is filed once until then; a file or KVS if that bites.
  let filed = new Map(); // groupKey -> {key, attached}
  let queue = Promise.resolve();
  const watcher = watchRollbacks({ store, get, jira }, pollMs);
  const handle = async (payload) => {
    const firing = firingOf(payload);
    if (!firing.length) {
      filed = new Map([...filed].filter(([k]) => k !== payload.groupKey));
      return { filed: null, why: 'no firing alerts' };
    }
    const known = filed.get(payload.groupKey);
    if (known?.attached) return { key: known.key, already: true };
    const end = endFor(firing[0].at, Date.now() / 1000);
    const file = fileOf(await documentOf(store, end, get), end);
    const { summary, lines } = alertText(payload, firing[0]);
    const key = known?.key ?? (await createIncident(jira, project, summary, [...lines, readLine(file)])).key;
    filed = new Map(filed).set(payload.groupKey, { key, attached: false });
    await attach(jira, key, file);
    filed = new Map(filed).set(payload.groupKey, { key, attached: true });
    watcher.watch(key);
    console.log(`${key}: ${summary}. Attached ${file.name} (${file.about}): ${jira.site}/browse/${key}`);
    return { key };
  };
  const server = createServer((req, res) => {
    const reply = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (req.method !== 'POST') return reply(405, { error: 'POST an Alertmanager webhook here' });
    if (secret && !sameSecret(req.headers.authorization, `Bearer ${secret}`)) return reply(401, { error: 'wrong or missing bearer token' });
    const done = bodyOf(req).then((text) => {
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        throw failed(400, 'the payload is not JSON');
      }
      const run = queue.then(() => handle(payload));
      queue = run.catch(() => {});
      return run;
    });
    done.then((body) => reply(200, body), (err) => {
      console.error(`push-incident: ${err.message}`);
      reply(err.status ?? 500, { error: err.message });
    });
  });
  server.on('error', (err) => {
    console.error(`push-incident: could not listen on port ${port} (${err.code ?? err.message}); pick another with --serve`);
    process.exitCode = 1;
  });
  server.listen(port, () => console.log(`Listening for Alertmanager webhooks on port ${server.address().port}; incidents are filed in ${project}, `
    + `and their rollback requests checked every ${pollMs / 1000} s.`));
  return server;
}

/** The rollback request the app filed for incident `key`, among the work items linked to it (src/fix-check.js links
    it): the one whose summary names `key` as the app writes it, with its status; null before one is filed. */
function rollbackRequestOf(key, links) {
  return (Array.isArray(links) ? links : []).map((link) => link?.inwardIssue ?? link?.outwardIssue)
    .find((linked) => incidentInSummary(linked?.fields?.summary) === key) ?? null;
}

/** For each incident filed here: every `pollMs`, Jira is asked for its links; once the rollback request the app filed
    for it is in a done status (the app's own rule, src/rollback.js isDoneStatus: not declined or cancelled), the 10
    minutes to now are attached to it as its after-window, once. A failed read or push is tried again at the next
    poll. */
function watchRollbacks({ store, get, jira }, pollMs) {
  // ponytail: in memory, as the groups filed are; a restart forgets the incidents watched (push those with --after)
  let watched = new Map(); // incident key -> when it was filed (ms)
  let polling = false;
  const forget = (key) => { watched = new Map([...watched].filter(([k]) => k !== key)); };
  const check = async (key) => {
    const issue = await jiraCall(jira, 'GET', `/rest/api/3/issue/${encodeURIComponent(key)}?fields=issuelinks`,
      { what: `the links of ${key}`, needs: 'Browse projects' });
    const request = rollbackRequestOf(key, issue?.fields?.issuelinks);
    if (!request || !isDoneStatus(request.fields?.status)) return;
    const file = await pushAfter(jira, store, get, key);
    forget(key);
    console.log(`${key}: its rollback request ${request.key} is done. Attached ${file.name} (${file.about}), the 10 minutes after it; `
      + `Sherlog checks the fix: ${jira.site}/browse/${key}`);
  };
  const poll = async () => {
    if (polling) return; // a poll still going (a slow store or Jira) is not run twice at once
    polling = true;
    for (const [key, since] of watched) {
      if (Date.now() - since > WATCH_MS) forget(key);
      else await check(key).catch((err) => console.error(`push-incident: ${key}: ${err.message}; tried again at the next poll`));
    }
    polling = false;
  };
  setInterval(poll, pollMs).unref(); // the server keeps the process running; a port refused ends it
  return { watch: (key) => { watched = new Map(watched).set(key, Date.now()); } };
}

// --- the command line -----------------------------------------------------------------------------------------

function optionsOf(argv) {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: OPTIONS, strict: true }));
  } catch (err) {
    throw new Error(`${err.message} (see --help)`, { cause: err });
  }
  if (values.help || !argv.length) return { help: true };
  const modes = ['out', 'issue', 'project'].filter((m) => values[m] !== undefined);
  const poll = Number(values.poll);
  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos -- anchored, no nested repeat: linear in the input
  if (values.poll !== undefined && (values.serve === undefined || !/^\d+(\.\d+)?$/.test(values.poll) || !(poll > 0 && poll * 1000 <= WATCH_MS))) {
    throw new Error(`--poll goes with --serve, and is how often to ask Jira, in seconds, up to a week (default ${POLL_SECONDS})`);
  }
  if (values.after && (values.issue === undefined || modes.length > 1 || values.serve !== undefined || values.at !== undefined)) {
    throw new Error('--after takes --issue KEY, the incident, and no --at, --out, --project or --serve: it reads the 10 minutes to now');
  }
  const intake = values['to-webtrigger'] !== undefined;
  if (intake && (values.out !== undefined || values.project !== undefined || values.serve !== undefined)) {
    throw new Error('--to-webtrigger takes --issue KEY, --after --issue KEY, or neither (a new incident in the project picked '
      + 'in Sherlog settings), and no --out, --project or --serve');
  }
  if (values.serve !== undefined) {
    if (values.project === undefined || modes.length > 1 || values.at !== undefined || values.summary !== undefined) {
      throw new Error('--serve takes --project KEY, and no --out, --issue, --at or --summary: each alert gives its own');
    }
    if (!/^\d{1,5}$/.test(values.serve) || Number(values.serve) > 65535) throw new Error('--serve must be a port number, such as 9095');
  } else if (modes.length !== 1 && !intake) {
    throw new Error('give one of --out FILE, --issue KEY or --project KEY (see --help)');
  }
  if (values.issue !== undefined && !ISSUE_KEY.test(values.issue)) throw new Error('--issue must be a work item key, such as OPS-123');
  if (values.project !== undefined && !isProjectKey(values.project)) throw new Error('--project must be a project key, such as OPS');
  if (values.summary !== undefined && (intake ? values.issue !== undefined : values.project === undefined)) {
    throw new Error('--summary goes with --project, or --to-webtrigger without --issue');
  }
  return { ...values, store: storeUrlOf(values.store) };
}

async function main(argv, env) {
  const opts = optionsOf(argv);
  if (opts.help) return console.log(USAGE);
  const now = Date.now() / 1000;
  const started = startOf(opts.at, now);
  // refused before the store is read
  const intake = opts['to-webtrigger'] === undefined ? null : intakeOf(opts['to-webtrigger'], env);
  const jira = opts.out === undefined && !intake ? jiraOf(env) : null;
  const store = { url: opts.store, config: await configOf(opts) };
  const get = storeGet(env.STORE_TOKEN?.trim() || null);
  if (intake) return toIntake(intake, opts, store, get, endFor(started, now));
  if (opts.serve !== undefined) {
    return serve(Number(opts.serve), { project: opts.project, store, get, jira, secret: env.WEBHOOK_TOKEN?.trim() || null,
      pollMs: Number(opts.poll ?? POLL_SECONDS) * 1000 });
  }
  if (opts.after) {
    const file = await pushAfter(jira, store, get, opts.issue);
    return console.log(`Attached ${file.name} to ${opts.issue} (${file.about}), the 10 minutes after the rollback; Sherlog checks the fix by itself: ${jira.site}/browse/${opts.issue}`);
  }
  const end = endFor(started, now);
  const file = fileOf(await documentOf(store, end, get), end);
  if (opts.out !== undefined) {
    await writeFile(opts.out, file.text);
    return console.log(`Wrote ${opts.out}: ${file.about}.`);
  }
  let key = opts.issue;
  if (key === undefined) {
    const summary = oneLine(opts.summary ?? `Incident from ${utc(started)}`, MAX_SUMMARY_CHARS);
    const made = await createIncident(jira, opts.project, summary, [readLine(file)]);
    key = made.key;
    console.log(`Filed ${key} (${made.type}): ${summary}`);
  }
  await attach(jira, key, file);
  return console.log(`Attached ${file.name} to ${key} (${file.about}); Sherlog investigates it by itself: ${jira.site}/browse/${key}`);
}

main(process.argv.slice(2), process.env).catch((err) => {
  console.error(`push-incident: ${err.message}`);
  process.exitCode = 1;
});
