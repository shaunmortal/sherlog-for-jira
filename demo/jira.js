// The browser demo's stand-in for Jira and Confluence: work items, comments, links and pages kept in the page, and the
// few REST addresses Sherlog calls, answered in their shape. An address it does not know is a 404, as in Jira.
const PROJECT = { id: '10000', key: 'OPS', name: 'Operations' };
const TYPES = [{ id: '1', name: 'Incident', subtask: false }, { id: '2', name: 'Change', subtask: false }, { id: '3', name: 'Task', subtask: false }];
export const STATUS = { open: { id: '1', name: 'Open', statusCategory: { key: 'new' } }, done: { id: '3', name: 'Completed', statusCategory: { key: 'done' } } };
const SPACE = { id: '98305', key: 'OPS', name: 'Operations', type: 'global' };

/** What the stand-in holds, for the page to draw. */
export const site = { issues: [], pages: [] };

const ok = (body, status = 200) => ({ ok: true, status, json: async () => structuredClone(body), text: async () => JSON.stringify(body) });
const missing = { ok: false, status: 404, json: async () => ({ errorMessages: ['Not found'] }), text: async () => '' };
const issueOf = (key) => site.issues.find((i) => i.key === key);
const shown = ({ id, key, fields }) => ({ id, key, fields: { ...fields, project: PROJECT } });

function create(fields, by) {
  const n = site.issues.length + 1;
  const issue = { id: String(10000 + n), key: `${PROJECT.key}-${n}`, by, comments: [], links: [], pages: [], attachments: [],
    fields: { labels: [], ...fields, issuetype: TYPES.find((t) => t.id === fields.issuetype.id), status: STATUS.open, created: new Date().toISOString() } };
  site.issues = [...site.issues, issue];
  return issue;
}

/** What each kind of write on one work item adds to it. */
const ON_ISSUE = {
  comment: (issue, body, by) => { issue.comments = [...issue.comments, { by, at: Date.now(), body: body.body }]; },
  remotelink: (issue, body) => { issue.pages = [...issue.pages, body.object]; },
  attachments: (issue, form) => { issue.attachments = [...issue.attachments, /filename="([^"]+)"/.exec(form)[1]]; },
  properties: () => {},
};

export async function requestJira(by, path, { method = 'GET', body } = {}) {
  const url = new URL(String(path), 'https://stand-in.invalid');
  const [what, key, part] = url.pathname.replace('/rest/api/3/', '').split('/');
  const read = () => JSON.parse(body);
  if (what === 'mypermissions') {
    const asked = url.searchParams.get('permissions').split(',');
    return ok({ permissions: Object.fromEntries(asked.map((p) => [p, { key: p, havePermission: true }])) });
  }
  if (what === 'project' && key === 'search') return ok({ values: [PROJECT] });
  if (what === 'search') return ok({ issues: site.issues.filter((i) => url.searchParams.get('jql').includes(i.key)).map(shown) });
  if (what === 'issueLink') {
    const { type, inwardIssue, outwardIssue } = read();
    for (const [from, to] of [[inwardIssue.key, outwardIssue.key], [outwardIssue.key, inwardIssue.key]]) {
      issueOf(from).links = [...issueOf(from).links, { type: type.name, key: to }];
    }
    return ok({}, 201);
  }
  if (what !== 'issue') return missing;
  if (key === 'createmeta') return ok({ issueTypes: TYPES });
  if (!key && method === 'POST') return ok({ key: create(read().fields, by).key }, 201);
  const issue = issueOf(key);
  if (!issue) return missing;
  if (!part) return ok(shown(issue));
  if (method === 'GET' || !(part in ON_ISSUE)) return missing;
  ON_ISSUE[part](issue, part === 'attachments' ? body : read(), by);
  return ok({}, 201);
}

export async function requestConfluence(path, { method = 'GET', body } = {}) {
  const { pathname } = new URL(String(path), 'https://stand-in.invalid');
  if (pathname === '/wiki/api/v2/spaces') return ok({ results: [SPACE], _links: {} });
  if (pathname !== '/wiki/api/v2/pages' || method !== 'POST') return missing;
  const { title, body: { value } } = JSON.parse(body);
  const id = String(site.pages.length + 1);
  site.pages = [...site.pages, { id, title, doc: JSON.parse(value) }];
  return ok({ id, _links: { base: '', webui: `#page-${id}` } });
}

/** A person moves a work item to a done status: what changed, as Jira's event tells the app. */
export function complete(key) {
  const issue = issueOf(key);
  issue.fields = { ...issue.fields, status: STATUS.done };
  return { issue: shown(issue), changelog: { id: `${key}-done`, items: [{ field: 'status', fieldId: 'status', to: STATUS.done.id }] }, associatedStatuses: [STATUS.done] };
}
