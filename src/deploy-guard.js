// The deploy guard (manifest.yml, webtrigger sherlog-deploy-guard): a deploy pipeline (a GitHub Actions step, the
// composite action in .github/actions/sherlog-deploy-guard, a Bitbucket Pipelines step, or curl) asks Sherlog before
// it deploys a service, and Sherlog holds the deploy (409) while an open incident names that service as its root cause
// and its fix is not verified: the resolve gate's rule (src/gate.js needsFixCheck), so a person who signs off in the
// panel clears it too. Anything else is clear (200). The rule, in order, each step only for what the one before kept:
// - the newest runs on the site, as the dashboard reads them (storedRuns, at most 300), whose answer from monitoring
//   is the service asked about, in any case, and whose fix check has not cleared;
// - of those, the work items Jira says are not in a Done-category status, asked as the app, 100 at a time (Jira's bulk
//   fetch, which answers a key it no longer has in `issueErrors` rather than refusing the whole request, as a JQL
//   search would): a resolved incident holds nothing;
// - of those, each run read whole with its sign-off, which counts only for the run it was given on (signedOff).
// The request's commit is checked and logged, not matched: Sherlog keeps no deploy commit (Teamwork Graph's deploy is
// asked as the person looking, and never stored: src/teamwork-graph.js), and any deploy of the culprit is held anyway.
//
// Inbound only, as the alert intake (src/intake.js) is, and checked the same way, each step before the next: its own
// secret, made in Sherlog settings, as `Authorization: Bearer`, compared in constant time; then the body, at most
// MAX_GUARD_BYTES; then the site's share of requests this hour (src/limits.js, counted apart from the intake's); then
// strict JSON. The answer is one of the manifest's static outputs (OUT): fixed words, nothing of the site's, and no
// egress, so the Forge-only edition stays eligible for Runs on Atlassian. Jira is Atlassian's own API, asked as the
// app with the scope the app already has (read:jira-work).
//
// When Sherlog cannot read its runs or Jira, the deploy goes through, saying it was not checked (200), unless a Jira
// admin set the guard to fail closed (503), as the resolve gate's gateFailsClosed does. Settings it cannot read are
// the defaults: it cannot know it was asked to fail closed. Each decision is logged, with the incidents that held it,
// and written to each incident's signed record when it changes there (recordDecision, src/record.js).
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { storedRuns } from './dashboard-page.js';
import { SERVICE_NAME } from './engine/incident.js';
import { needsFixCheck, signedOff, signoffKey } from './gate.js';
import { addressOf, counted, rotateSecret, sentSecret } from './intake.js';
import { SherlogError } from './sherlog.js';
import { isAdmin, json, readRun } from './shared.js';
import { note } from './record.js';

export const GUARD_MODULE = 'sherlog-deploy-guard';
/** {secretAt, failsClosed}: when the secret was made, and whether the guard holds a deploy it could not check. */
export const GUARD_KEY = 'deploy-guard';
// the name the secret is kept under in Forge's secret storage, not the secret itself, which is made at random in settings
// nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
export const GUARD_SECRET = 'deploy-guard-secret'; // a Forge secret, never sent back to a page
const USAGE_KEY = 'deploy-guard:usage';
export const MAX_GUARD_BYTES = 1000; // a service, a commit and an environment take a fifth of it
/** The answers, by the key of the manifest's static output that says each (test/edition.test.js checks both). */
export const OUT = { clear: 'clear', held: 'held', unchecked: 'clear-unchecked', heldUnchecked: 'held-unchecked',
  unauthorized: 'unauthorized', bad: 'bad-request', tooLarge: 'too-large', limited: 'rate-limited', failed: 'failed' };
const BULK = 100; // the most work items Jira's bulk fetch takes at once
const FIELDS = ['service', 'commit', 'environment'];
const COMMIT = /^[0-9a-f]{7,64}$/; // a SHA-1 or SHA-256 commit, or its short form
const ENVIRONMENT = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/;
const MAX_SHOWN = 40; // of a field's name that is not one of FIELDS, in the log

/** A request the caller should not send again as it is (400), with why, for the log. */
const refused = (why) => Object.assign(new SherlogError(why), { status: 400 });

/** Whether `run` holds a deploy of `service` (in lower case): Sherlog's answer from monitoring names it as the root
    cause, in any case, and waits on its fix check, with no sign-off given on this run. */
export const holds = (run, service, signoff = null) => needsFixCheck(run) && run.verdict.answer.toLowerCase() === service
  && !signedOff(run, signoff);

/** The request's {service, commit, environment}: the service and commit in lower case, the others null when not
    given. Anything else throws a refusal (400) saying why. */
export function readRequest(body) {
  let asked;
  try {
    asked = JSON.parse(body);
  } catch {
    throw refused('the body is not JSON');
  }
  if (!asked || typeof asked !== 'object' || Array.isArray(asked)) throw refused('the body must be a JSON object: {"service": "checkout"}');
  const extra = Object.keys(asked).find((k) => !FIELDS.includes(k));
  if (extra !== undefined) {
    const shown = extra.length > MAX_SHOWN ? `${extra.slice(0, MAX_SHOWN)}…` : extra;
    throw refused(`unexpected field ${JSON.stringify(shown)}: send service, and optionally commit and environment`);
  }
  const { service, commit = null, environment = null } = asked;
  // SERVICE_NAME is anchored with no nested repeat, so it takes time linear in the name
  // nosemgrep: ajinabraham.njsscan.dos.regex_dos.regex_dos
  if (typeof service !== 'string' || !SERVICE_NAME.test(service.toLowerCase())) {
    throw refused('service must be the name of a service, as Sherlog names it: such as checkout');
  }
  if (commit !== null && (typeof commit !== 'string' || !COMMIT.test(commit.toLowerCase()))) {
    throw refused('commit must be a commit SHA in hex, 7 to 64 characters');
  }
  if (environment !== null && (typeof environment !== 'string' || !ENVIRONMENT.test(environment))) {
    throw refused('environment must be a name of letters, digits, ".", "_" or "-", at most 40');
  }
  return { service: service.toLowerCase(), commit: commit?.toLowerCase() ?? null, environment };
}

/** Which of `keys` Jira has in a status that is not Done-category, asked as the app: one whose status Jira does not
    give may be open. A key Jira no longer has, or will not show, is not open; an answer with no list of work items
    cannot say, so it throws. */
async function openOf(keys) {
  const open = new Set();
  for (let i = 0; i < keys.length; i += BULK) {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/bulkfetch`, { method: 'POST', headers: json,
      body: JSON.stringify({ issueIdsOrKeys: keys.slice(i, i + BULK), fields: ['status'] }) });
    if (!res.ok) throw new Error(`Jira answered ${res.status} for the incidents' statuses`);
    for (const issue of (await res.json()).issues) {
      if (issue.fields?.status?.statusCategory?.key !== 'done') open.add(issue.key);
    }
  }
  return open;
}

/** The open incidents whose run holds a deploy of `service`, newest first (`held`), and every incident whose answer
    from monitoring names it (`answering`). */
async function waitingOn(service) {
  const runs = await storedRuns();
  const named = runs.filter((r) => holds(r, service)).map((r) => r.issueKey);
  const open = await openOf(named);
  const read = await Promise.all(named.filter((key) => open.has(key))
    .map(async (key) => ({ key, run: await readRun(key), signoff: await kvs.get(signoffKey(key)) })));
  return { held: read.filter(({ run, signoff }) => holds(run, service, signoff)).map(({ key }) => key),
    answering: runs.filter((r) => r.kind === 'monitoring' && r.verdict?.answer?.toLowerCase() === service).map((r) => r.issueKey) };
}

/** The decision in the record of each incident it concerns, only when it changes, so a pipeline asking again and again
    adds nothing: a hold on each incident holding the deploy whose last recorded decision was not a hold, and a clear on
    each other incident naming the service whose last was. Best effort, as every entry is (src/record.js note). */
async function recordDecision({ service, commit, environment }, { held, answering }) {
  const data = (decision) => ({ decision, service, commit, environment });
  for (const key of held) await note(key, 'deploy-guard', data('held'), { skip: (head) => head.guard === 'held', mark: { guard: 'held' } });
  for (const key of answering.filter((k) => !held.includes(k))) {
    await note(key, 'deploy-guard', data('clear'), { skip: (head) => head.guard !== 'held', mark: { guard: 'clear' } });
  }
}

/** Held or clear, logged with why; when it cannot be told, clear unless the admin set the guard to fail closed. */
async function decide({ service, commit, environment }) {
  const failsClosed = await kvs.get(GUARD_KEY).then((kept) => kept?.failsClosed === true, (err) => {
    console.error('sherlog deploy guard could not read its settings, so it fails open', err);
    return false;
  });
  try {
    const found = await waitingOn(service);
    const keys = found.held;
    const what = [service, commit && `commit ${commit}`, environment && `to ${environment}`].filter(Boolean).join(', ');
    console.log(`sherlog deploy guard ${keys.length ? `held ${what}: waiting on the fix check of ${keys.join(', ')}`
      : `cleared ${what}: no open incident waits on its fix check`}`);
    await recordDecision({ service, commit, environment }, found);
    return keys.length ? OUT.held : OUT.clear;
  } catch (err) {
    console.error(`sherlog deploy guard could not check ${service}, so it ${failsClosed ? 'holds the deploy' : 'lets the deploy through'}`, err);
    return failsClosed ? OUT.heldUnchecked : OUT.unchecked;
  }
}

/** Checked in this order, each before the next is read: the secret, a POST with a body, its size, the site's share,
    the JSON. */
async function take(request) {
  if (!sentSecret(request?.headers, await kvs.getSecret(GUARD_SECRET))) return OUT.unauthorized;
  if (request.method !== 'POST' || typeof request.body !== 'string') throw refused('it takes a POST with a JSON body');
  if (Buffer.byteLength(request.body) > MAX_GUARD_BYTES) return OUT.tooLarge;
  if (!(await counted(USAGE_KEY))) return OUT.limited;
  return decide(readRequest(request.body));
}

/** The web trigger's function: an output key, always; a refusal or a failure is logged, never thrown. */
export async function deployGuard(request) {
  try {
    return { outputKey: await take(request) };
  } catch (err) {
    if (err.status === 400) {
      console.log('sherlog deploy guard refused', err.message);
      return { outputKey: OUT.bad };
    }
    console.error('sherlog deploy guard failed', err);
    return { outputKey: OUT.failed };
  }
}

// --- Sherlog settings: a Jira admin's alone -------------------------------------------------------------------------

const NOT_ADMIN = 'Only a Jira admin can set up the deploy guard.';
const admins = (fn) => async (req) => ((await isAdmin()) ? fn(req) : { error: NOT_ADMIN });
const kept = async () => (await kvs.get(GUARD_KEY)) ?? {};

export function defineDeployGuard(resolver) {
  resolver.define('guard:get', admins(async () => {
    const { secretAt = null, failsClosed = false } = await kept();
    return { url: await addressOf(GUARD_MODULE, 'deploy guard'), secretAt, failsClosed };
  }));
  // a Jira admin's request to make a new random secret: GUARD_SECRET names where Forge keeps it, it is not a secret
  // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret
  resolver.define('guard:secret', admins(() => rotateSecret(GUARD_SECRET, GUARD_KEY)));
  resolver.define('guard:mode', admins(async ({ payload }) => {
    const failsClosed = payload?.failsClosed;
    if (typeof failsClosed !== 'boolean') return { error: 'Say whether the deploy guard fails closed: true or false.' };
    await kvs.set(GUARD_KEY, { ...(await kept()), failsClosed });
    return { failsClosed };
  }));
}
