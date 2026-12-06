// "Create a demo incident", from the dashboard or a panel: the whole loop on a practice incident, with no store
// connected and no admin.
import api, { route } from '@forge/api';
import { SherlogError } from './sherlog.js';
import { countRun } from './limits.js';
import { DEMO_SUMMARY, demoFields, demoWorkType, isProjectKey } from './demo.js';
import { readUsage, start } from './start.js';
import { cantCreate, holds, issueKeyOf, json } from './shared.js';

/** File a practice incident as the person, then investigate it by itself from Sherlog's demo store. */
async function createDemo(project, cloudId) {
  if (!isProjectKey(project)) return { error: 'Pick a project.' };
  if (!(await holds('CREATE_ISSUES', { projectKey: project }))) return { error: cantCreate(project) };
  const limited = countRun(await readUsage(), new Date()).refused; // refuse before filing a work item with no run
  if (limited) return { error: limited };
  const user = api.asUser();
  const meta = await user.requestJira(route`/rest/api/3/issue/createmeta/${project}/issuetypes`, { headers: json });
  const types = meta.ok ? ((await meta.json()).issueTypes || []) : [];
  const fileAs = (pick) => user.requestJira(route`/rest/api/3/issue`, {
    method: 'POST', headers: json, body: JSON.stringify({ fields: demoFields(project, pick) }),
  });
  let pick = demoWorkType(types);
  if (!pick) return { error: cantCreate(project) };
  let made = await fileAs(pick);
  if (!made.ok && /incident/i.test(pick.type.name)) { // an Incident with required fields of its own: a Task labelled incident
    pick = demoWorkType(types, { skipIncident: true });
    if (pick) made = await fileAs(pick);
  }
  if (!made.ok) {
    const said = await made.json().catch(() => ({}));
    const why = [...(said.errorMessages || []), ...Object.values(said.errors || {})].join(' ');
    return { error: `Jira refused the demo incident (${made.status})${why ? `: ${why}` : '.'}` };
  }
  const { key } = await made.json();
  // investigated by itself, as a new incident is on a site with its monitoring connected
  let refused;
  try {
    refused = (await start(key, cloudId, { kind: 'monitoring', demoStore: true, end: Date.now() / 1000 }, 'automation')).refused;
  } catch (err) { // the work item exists: say so, and why its run did not start
    console.error('sherlog demo run not started', key, err);
    refused = err instanceof SherlogError ? err.message : 'Sherlog could not start on it. Try again in a minute.';
  }
  return { key, summary: DEMO_SUMMARY, ...(refused ? { refused } : {}) };
}

export function defineDemo(resolver) {
  resolver.define('demo:create', async ({ payload, context }) => {
    // from the dashboard, the project picked; from a panel, that work item's project
    const project = payload?.project || context?.extension?.project?.key || issueKeyOf(context)?.replace(/-\d+$/, '');
    try {
      return await createDemo(project, context.cloudId);
    } catch (err) {
      console.error('sherlog demo incident failed', err);
      return { error: err instanceof SherlogError ? err.message : 'The demo incident could not be created. Try again in a minute.' };
    }
  });
  resolver.define('demo:projects', projectsResolver('create'));
}

/** A resolver listing projects to pick from, as {label, value} options, by name: those the person can `action` in
    Jira's words ("create" work items in, or "view"), asked as them. */
export const projectsResolver = (action) => async () => {
  try {
    // ponytail: the first 50 projects by name; a search box if sites with more need it
    const res = await api.asUser().requestJira(route`/rest/api/3/project/search?action=${action}&orderBy=name&maxResults=50`, { headers: json });
    if (!res.ok) return { error: `Jira answered ${res.status} for your projects.` };
    return { projects: ((await res.json()).values || []).map((p) => ({ label: `${p.name} (${p.key})`, value: p.key })) };
  } catch (err) {
    console.error('sherlog projects failed', err);
    return { error: 'Your projects could not be read. Try again in a minute.' };
  }
};
