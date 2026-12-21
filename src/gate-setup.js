// "Add the resolve gate for me", on the settings page: Sherlog's own validator (manifest.yml, sherlog-fix-gate; the rule
// is src/gate.js) added to every transition that resolves an incident in the workflow(s) a project's incident work type
// uses: into a Done status, but not one that closes it as cancelled, declined, rejected, won't do or a duplicate (by
// the transition's name or its status's, src/rollback.js notCarriedOut), so a false alarm can always be closed. Taken
// off again, as the app, for a Jira admin. It changes nothing else: each workflow is read, sent back as read
// with one validator more (or fewer) on those transitions, at the version just read, and refused instead when it is
// read-only or another project uses it too. It keeps what it added (GATE_KEY), so Remove the gate undoes that alone.
//
// What this relies on, quoted from Jira Cloud's REST API v3 reference (api-group-workflows, api-group-projects):
// - POST /rest/api/3/workflows, "Bulk get workflows": "Returns a list of workflows and related statuses by providing
//   workflow names, workflow IDs, or project and issue types." Each workflow says `isEditable`, "Indicates if the
//   workflow can be edited", and its `scope`: "`GLOBAL` for company-managed projects and `PROJECT` for team-managed
//   projects." A status's `statusCategory` is TODO, IN_PROGRESS or DONE.
// - GET /rest/api/3/workflow/{workflowId}/projectUsages: "Returns a page of projects using a given workflow."
// - GET /rest/api/3/workflows/capabilities?workflowId=: "all rules organised into their broad categories (conditions,
//   validators, actions, triggers, screens) as well as the source location (Atlassian-provided, Connect, Forge)"; each
//   of `forgeRules` has `id`, "The unique ARI of the forge rule type", such as
//   "ari:cloud:ecosystem::extension/{appId}/{environmentId}/static/{moduleKey}".
// - POST /rest/api/3/workflows/update, "Bulk update workflows": "Update workflows and related statuses." Each workflow
//   needs `id`, `statuses`, `transitions` and `version`; `changeSummary` is "A description of the changes made by this
//   update, shown against the new version in the workflow's history." A 409 is "Returned if another workflow
//   configuration update task is ongoing", and `taskId` "If there is a [asynchronous task] operation, as a result of
//   this update."
// - A Forge validator in those rules: "Validator/Condition/Post function for Forge app.
//   { "ruleKey": "forge:expression-validator", "parameters": { "key": "ari:cloud:ecosystem::extension/{appId}/
//   {environmentId}/static/{moduleKey}", "config": ..., "id": ..., "disabled": "false", "tag": "" } }", where `key` is
//   "the identifier for the Forge app", `config` "the persistent stringified JSON configuration for the Forge rule"
//   and `id` "the ID of the Forge rule".
// - All four ask for the `manage:jira-configuration` scope; reading and updating ask for the *Administer Jira* global
//   permission, or *Administer projects* for a project-scoped (team-managed) workflow.
// - GET /rest/api/3/project/search?expand=issueTypes: "`issueTypes` Returns all issue types associated with the
//   project"; a project's `style` is classic (company-managed) or next-gen (team-managed).
// https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-workflows/
// Not exercised on a live site yet: docs/SETUP.md says what to check on the development site after a deploy.
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { randomUUID } from 'node:crypto';
import { isIncident } from './settings.js';
import { isProjectKey } from './demo.js';
import { notCarriedOut } from './rollback.js';
import { isAdmin, issueKeyOf, json, typeAndLabels } from './shared.js';

/** What Sherlog added: {projectKey, projectId, issueTypes, ari, at, workflows: [{id, name, transitions: [{id, name}]}]}. */
export const GATE_KEY = 'gate:installed';
const FORGE_VALIDATOR = 'forge:expression-validator';
const MODULE = '/static/sherlog-fix-gate'; // the end of the validator's ARI: its module key in manifest.yml
const MAX_SAID = 300;
const USAGE_PAGE = 50;
const NOT_ADMIN = { add: 'Only a Jira admin can add the resolve gate.', remove: 'Only a Jira admin can remove the resolve gate.' };
const PICK = 'Pick the project your incidents are filed in.';
const NOTHING_KEPT = 'Sherlog has not added the gate, so it has nothing of its own to remove. A gate added by hand is '
  + 'removed in the workflow editor.';
const PERMISSION = 'Sherlog needs Jira\'s "Manage Jira global settings" permission, which a site admin approves when '
  + 'updating the app. Nothing was changed: until then, add the gate by hand.';

/** A refusal Sherlog chose (`refused`), or Jira failing (`error`): either way, words for the admin. */
class GateStop extends Error {
  constructor(message, field = 'refused') {
    super(message);
    this.field = field;
  }
}
const refuse = (words) => { throw new GateStop(words); };
/** Jira's list, or none: a field left out is empty, never a crash. */
const list = (v) => (Array.isArray(v) ? v : []);

/** What Jira said with a failure, cut short: its errorMessages and field errors, or nothing. */
async function saidBy(res) {
  let body;
  try {
    body = await res.json();
  } catch {
    return '';
  }
  const said = [...list(body?.errorMessages), ...Object.values(body?.errors ?? {})].join(' ');
  return said.length > MAX_SAID ? `${said.slice(0, MAX_SAID - 1)}…` : said;
}

/** One request to Jira as the app; `what` it asks for, to say a failure in words. */
async function ask(path, what, body) {
  const res = await api.asApp().requestJira(path, body ? { method: 'POST', headers: json, body: JSON.stringify(body) } : { headers: json });
  if (res.ok) return res.json();
  if (res.status === 409) throw new GateStop('Jira is busy with another workflow change (409), so nothing was changed. Try again in a minute.', 'error');
  if (res.status === 401 || res.status === 403) throw new GateStop(`Jira refused (${res.status}) Sherlog's request for ${what}. ${PERMISSION}`, 'error');
  const said = await saidBy(res);
  throw new GateStop(`Jira answered ${res.status} to Sherlog's request for ${what}${said ? `: ${said.replace(/\.$/, '')}` : ''}. Nothing was changed.`, 'error');
}

const quoted = (workflows) => workflows.map((w) => `"${w.name}"`).join(', ');
const names = (transitions) => transitions.map((t) => t.name);
const isOurs = (ari) => (rule) => rule.ruleKey === FORGE_VALIDATOR && rule.parameters?.key === ari;
const newRule = (ari) => ({ ruleKey: FORGE_VALIDATOR, parameters: { key: ari, config: '{}', id: randomUUID(), disabled: 'false', tag: '' } });

/** The workflow as read, to send back with `change` applied to the validators of the transitions in `ids` and
    nothing else: the version just read, so a change made meanwhile is refused by Jira rather than overwritten. */
function edited(wf, ids, change, summary) {
  const { id, version, description, startPointLayout, loopedTransitionContainerLayout, statuses, transitions } = wf;
  return { id, version, description, startPointLayout, loopedTransitionContainerLayout, statuses, changeSummary: summary,
    transitions: transitions.map((t) => (ids.includes(t.id) ? { ...t, validators: change(list(t.validators)) } : t)) };
}

/** Send the edited workflows back, with the statuses they use as Jira gave them; Jira's background task, if it made
    one. `named` are the workflows as read, for their names. */
async function update(read, named, workflows) {
  const used = new Set(named.flatMap((wf) => list(wf.statuses).map((s) => s.statusReference)));
  const statuses = list(read.statuses).filter((s) => used.has(s.statusReference));
  const done = await ask(route`/rest/api/3/workflows/update`, `an update of ${quoted(named)}`, { statuses, workflows });
  return done?.taskId;
}

/** Why Sherlog will not edit this workflow for the project, or nothing: read-only, or used by another project. */
async function checkEditable(wf, project) {
  const own = `Give ${project.key}'s incident work type`;
  if (wf.isEditable !== true) {
    refuse(`"${wf.name}" is a workflow Jira does not let anyone edit, such as its built-in one. Sherlog changed nothing. ${own} a copy `
      + `of it (copy it in the workflow editor and assign the copy in ${project.key}'s workflow scheme), then click again.`);
  }
  if (wf.scope?.type === 'PROJECT') { // team-managed: the project's own, never another's
    if (wf.scope.project?.id !== project.id) refuse(`"${wf.name}" belongs to another project, so Sherlog will not edit it for ${project.key}.`);
    return;
  }
  const used = await ask(route`/rest/api/3/workflow/${wf.id}/projectUsages?${new URLSearchParams({ maxResults: String(USAGE_PAGE) })}`,
    `the projects that use "${wf.name}"`);
  const page = used.projects;
  if (!Array.isArray(page?.values)) refuse(`Jira did not say which projects use "${wf.name}", so Sherlog changed nothing.`);
  if (page.values.some((p) => p.id !== project.id) || page.nextPageToken) {
    refuse(`"${wf.name}" is also used by other projects, so adding the gate would change how their work items resolve. Sherlog `
      + `changed nothing. ${own} a workflow of its own (copy this one in the workflow editor and assign the copy in `
      + `${project.key}'s workflow scheme), then click again, or add the gate by hand.`);
  }
}

/** Sherlog's validator as Jira offers it on this workflow: its ARI. */
async function ourAri(wf) {
  const offered = await ask(route`/rest/api/3/workflows/capabilities?${new URLSearchParams({ workflowId: wf.id })}`,
    `the validators Jira offers on "${wf.name}"`);
  const found = list(offered.forgeRules).filter((r) => r.ruleType === 'Validator' && String(r.id).endsWith(MODULE));
  // ponytail: two apps with this module key are Sherlog's two editions on one site, which docs/ARCHITECTURE.md says never to do
  if (found.length > 1) {
    refuse("Two apps on this site offer Sherlog fix check (both of Sherlog's editions?), so Sherlog cannot tell which is "
      + 'itself and changed nothing. Add the gate by hand, or uninstall one.');
  }
  if (!found.length) {
    refuse(`Jira does not offer Sherlog fix check on "${wf.name}", so Sherlog changed nothing. If you have just updated `
      + 'Sherlog, a site admin may still need to approve its new version.');
  }
  return found[0].id;
}

/** Each workflow of the project's incident work types, checked, with its transitions that resolve: those to gate, and
    those that already have Sherlog's validator; and those into Done it leaves alone, which close without resolving. */
async function plan(project, types) {
  const read = await ask(route`/rest/api/3/workflows`, `the workflows of ${project.key}'s incident work type`,
    { projectAndIssueTypes: types.map((t) => ({ projectId: project.id, issueTypeId: t.id })) });
  const done = new Map(list(read.statuses).filter((s) => s.statusCategory === 'DONE').map((s) => [s.statusReference, s.name]));
  const plans = [];
  for (const wf of list(read.workflows)) {
    await checkEditable(wf, project);
    const into = list(wf.transitions).filter((t) => t.type !== 'INITIAL' && done.has(t.toStatusReference));
    if (!into.length) refuse(`"${wf.name}" has no transition into a status in the Done category, so there is nothing to gate. Sherlog changed nothing.`);
    const left = into.filter((t) => notCarriedOut(t.name) || notCarriedOut(done.get(t.toStatusReference)));
    const resolves = into.filter((t) => !left.includes(t));
    if (!resolves.length) {
      refuse(`"${wf.name}" has no transition that resolves an incident: its transitions into the Done category (${names(left).join(', ')}) `
        + "close it as cancelled, declined, rejected, won't do or a duplicate, which the gate leaves alone. Sherlog changed nothing.");
    }
    const ari = await ourAri(wf);
    const there = resolves.filter((t) => list(t.validators).some(isOurs(ari)));
    plans.push({ wf, ari, there, add: resolves.filter((t) => !there.includes(t)), left });
  }
  if (!plans.length) refuse(`Jira gave no workflow for ${project.key}'s incident work type, so there is nothing to gate. Sherlog changed nothing.`);
  return { read, plans };
}

/** The record after this change: the transitions Sherlog added now, with any it added before. */
function remembered(kept, project, types, plans) {
  const before = new Map(list(kept?.workflows).map((w) => [w.id, w.transitions]));
  const workflows = plans.filter((p) => p.add.length || before.has(p.wf.id)).map(({ wf, add }) => ({ id: wf.id, name: wf.name,
    transitions: [...(before.get(wf.id) ?? []), ...add.map(({ id, name }) => ({ id, name }))] }));
  return { projectKey: project.key, projectId: project.id, issueTypes: types.map((t) => t.id), ari: plans[0].ari, at: Date.now(), workflows };
}

async function addGate(projectKey) {
  if (!isProjectKey(projectKey)) refuse(PICK);
  const kept = (await kvs.get(GATE_KEY)) ?? null;
  if (kept && kept.projectKey !== projectKey) refuse(`The gate is on for ${kept.projectKey}. Remove it there first: Sherlog keeps track of one project's gate.`);
  const project = await ask(route`/rest/api/3/project/${projectKey}`, `the project ${projectKey}`);
  const types = list(project.issueTypes).filter((t) => !t.subtask && isIncident({ issuetype: t }));
  if (!types.length) {
    refuse(`${projectKey} has no work type Sherlog takes for incidents (one whose name says incident), so there is no workflow to gate. ${PICK}`);
  }
  const { read, plans } = await plan(project, types);
  const rows = (pick) => plans.filter((p) => pick(p).length).map((p) => ({ workflow: p.wf.name, transitions: names(pick(p)) }));
  const leftAlone = rows((p) => p.left);
  const answer = (done, changed) => ({ done, project: projectKey, changed, kept: rows((p) => p.there), ...(leftAlone.length ? { leftAlone } : {}) });
  const adding = plans.filter((p) => p.add.length);
  if (!adding.length) return { ...answer('already', []), gate: kept };
  const taskId = await update(read, adding.map((p) => p.wf), adding.map(({ wf, add, ari }) => edited(wf, add.map((t) => t.id), (v) => [...v, newRule(ari)],
    `Sherlog added its fix check validator to ${names(add).join(', ')}.`)));
  const changed = adding.map((p) => ({ workflow: p.wf.name, transitions: names(p.add) }));
  const gate = remembered(kept, project, types, plans);
  try {
    await kvs.set(GATE_KEY, gate);
  } catch (err) {
    console.error('sherlog resolve gate added but not noted', err);
    throw new GateStop(`Sherlog added its fix check to ${quoted(adding.map((p) => p.wf))} but could not note it, so Remove the gate cannot undo it. `
      + 'Remove it in the workflow editor if you need to.', 'error');
  }
  return { ...answer('added', changed), gate, ...(taskId ? { taskId } : {}) };
}

async function removeGate() {
  const kept = await kvs.get(GATE_KEY);
  if (!kept) refuse(NOTHING_KEPT);
  const read = await ask(route`/rest/api/3/workflows`, 'the workflows Sherlog gated', { workflowIds: kept.workflows.map((w) => w.id) });
  const removing = [];
  for (const { id, transitions } of kept.workflows) {
    const wf = list(read.workflows).find((w) => w.id === id);
    // ponytail: a second Sherlog validator an admin put by hand on a transition Sherlog gated goes with Sherlog's
    const gated = list(wf?.transitions).filter((t) => transitions.some((k) => k.id === t.id) && list(t.validators).some(isOurs(kept.ari)));
    if (!gated.length) continue;
    if (wf.isEditable !== true) refuse(`"${wf.name}" can no longer be edited, so Sherlog cannot take its validator off. Sherlog changed nothing.`);
    removing.push({ wf, gated });
  }
  if (removing.length) {
    await update(read, removing.map((r) => r.wf), removing.map(({ wf, gated }) => edited(wf, gated.map((t) => t.id), (v) => v.filter((rule) => !isOurs(kept.ari)(rule)),
      `Sherlog removed its fix check validator from ${names(gated).join(', ')}.`)));
  }
  await kvs.delete(GATE_KEY);
  return { done: removing.length ? 'removed' : 'gone', project: kept.projectKey,
    changed: removing.map(({ wf, gated }) => ({ workflow: wf.name, transitions: names(gated) })), gate: null };
}

/** An admin's action, answered in words: a refusal, Jira's failure, or losing touch with Jira mid-way. */
const admins = (refusal, fn) => async (req) => {
  if (!(await isAdmin())) return { error: refusal };
  try {
    return await fn(req);
  } catch (err) {
    if (err instanceof GateStop) return { [err.field]: err.message };
    console.error('sherlog resolve gate setup failed', err);
    return { error: `Sherlog lost touch with Jira (${err instanceof Error ? err.message : err}), so it cannot tell whether the workflow changed. `
      + 'Click again: Sherlog reads the workflow first and changes only what is still to do.' };
  }
};

/** The projects with a work type Sherlog takes for incidents, as the admin sees them. */
async function incidentProjects() {
  let res;
  try {
    // ponytail: the first 100 projects by name; a search box if sites with more need it
    res = await api.asUser().requestJira(route`/rest/api/3/project/search?${new URLSearchParams({ expand: 'issueTypes', orderBy: 'name', maxResults: '100' })}`, { headers: json });
  } catch (err) {
    console.error('sherlog incident projects failed', err);
    return { error: 'Sherlog could not ask Jira for your projects just now. Try again in a minute.' };
  }
  if (!res.ok) return { error: `Jira answered ${res.status} when Sherlog asked for your projects. Try again in a minute.` };
  const projects = list((await res.json()).values).filter((p) => list(p.issueTypes).some((t) => !t.subtask && isIncident({ issuetype: t })));
  return { projects: projects.map((p) => ({ label: `${p.name} (${p.key}), ${p.style === 'next-gen' ? 'team' : 'company'}-managed`, value: p.key })) };
}

/** Whether the gate Sherlog added covers this work item: its project and work type. Jira is asked only in that project. */
export async function gateOn(issueKey) {
  const kept = await kvs.get(GATE_KEY);
  if (!kept || !issueKey || issueKey.split('-')[0] !== kept.projectKey) return { on: false };
  try {
    const { issuetype } = await typeAndLabels(issueKey);
    return kept.issueTypes.includes(issuetype?.id) ? { on: true, project: kept.projectKey } : { on: false };
  } catch (err) {
    console.error('sherlog glance could not tell whether the gate covers', issueKey, err);
    return { on: false };
  }
}

export function defineGateSetup(resolver) {
  resolver.define('gate:projects', admins(NOT_ADMIN.add, incidentProjects));
  resolver.define('gate:add', admins(NOT_ADMIN.add, ({ payload }) => addGate(payload?.project)));
  resolver.define('gate:remove', admins(NOT_ADMIN.remove, removeGate));
  resolver.define('gate:glance', ({ context }) => gateOn(issueKeyOf(context)));
}
