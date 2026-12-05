// "Add the resolve gate for me" (src/gate-setup.js): Sherlog's validator added to, and removed from, the transitions
// into Done of the workflow a project's incident work type uses, as the app, for a Jira admin. Jira is a fake site
// answering the endpoints of Jira Cloud's REST API v3 as its reference shapes them (workflows, workflows/update,
// workflows/capabilities, workflow/{id}/projectUsages, project, project/search), so each test reads what was sent.
import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mypermissions, route, setIn } from './forge-fakes.js';

const store = new Map();
const defs = {};
let site;
let sent;
let admin;
let kvsSet = setIn(store);

mock.module('@forge/kvs', { namedExports: { kvs: {
  get: async (k) => structuredClone(store.get(k)),
  set: (k, v) => kvsSet(k, v),
  delete: async (k) => { store.delete(k); },
} } });
mock.module('@forge/api', {
  defaultExport: {
    asUser: () => ({ requestJira: (p, o) => (String(p).startsWith('/rest/api/3/mypermissions?') ? adminAnswer(p) : jira(p, o, 'user')) }),
    asApp: () => ({ requestJira: (p, o) => jira(p, o, 'app') }),
  },
  namedExports: { route, fetch: async () => { throw new Error('no network in tests'); } },
});

const { GATE_KEY, defineGateSetup } = await import('../src/gate-setup.js');
defineGateSetup({ define: (name, fn) => { defs[name] = fn; } });
const call = (name, payload = {}, issue = 'INC-4') => defs[name]({ payload, context: { cloudId: 'c1', extension: { issue: { key: issue } } } });

const ARI = 'ari:cloud:ecosystem::extension/5d1c2b3a-0000-4000-8000-000000000001/9e8f7a6b-0000-4000-8000-000000000002/static/sherlog-fix-gate';
const OTHER_ARI = 'ari:cloud:ecosystem::extension/aaaa/bbbb/static/linked-issue-validator';
const PERMISSION = { id: 'r-1', ruleKey: 'system:check-permission-validator', parameters: { permissionKey: 'RESOLVE_ISSUES' } };
const OTHER_APP = { id: 'r-2', ruleKey: 'forge:expression-validator', parameters: { key: OTHER_ARI, config: '{"links":1}', disabled: 'false', tag: '' } };
const STATUSES = [
  { id: '10010', name: 'Open', statusCategory: 'TODO', statusReference: '10010', scope: { type: 'GLOBAL' }, description: '' },
  { id: '10011', name: 'Work in progress', statusCategory: 'IN_PROGRESS', statusReference: '10011', scope: { type: 'GLOBAL' }, description: '' },
  { id: '10012', name: 'Resolved', statusCategory: 'DONE', statusReference: '10012', scope: { type: 'GLOBAL' }, description: 'Fixed' },
  { id: '10013', name: 'Closed', statusCategory: 'DONE', statusReference: '10013', scope: { type: 'GLOBAL' }, description: '' },
];
const UNUSED = { id: '10099', name: 'Triage', statusCategory: 'TODO', statusReference: '10099', scope: { type: 'GLOBAL' }, description: '' };
const transition = (id, name, type, to, more = {}) => ({ id, name, type, toStatusReference: to, description: '', links: [], actions: [],
  validators: [], triggers: [], properties: {}, ...more });

/** The workflow a JSM-style incident project uses, as Bulk get workflows returns it. */
const incidentWorkflow = (more = {}) => ({
  id: 'wf-inc', name: 'Incident workflow', description: 'For incidents', isEditable: true, scope: { type: 'GLOBAL' },
  version: { id: '6f6c988b-2590-4358-90c2-5f7960265592', versionNumber: 7 }, startPointLayout: { x: -100, y: -153 },
  statuses: STATUSES.map((s, i) => ({ statusReference: s.statusReference, layout: { x: i * 200, y: -16 }, properties: {}, deprecated: false })),
  transitions: [
    transition('1', 'Create', 'INITIAL', '10013'), // a create straight into Done: not a resolve, never gated
    transition('11', 'Start work', 'DIRECTED', '10011', { links: [{ fromPort: 0, fromStatusReference: '10010', toPort: 1 }], validators: [PERMISSION] }),
    transition('21', 'Resolve', 'DIRECTED', '10012', { links: [{ fromPort: 0, fromStatusReference: '10011', toPort: 1 }], validators: [PERMISSION],
      conditions: { operation: 'ALL', conditions: [{ id: 'c-1', ruleKey: 'system:restrict-issue-transition', parameters: { roleIds: '10002' } }], conditionGroups: [] },
      properties: { 'jira.i18n.title': 'resolve.title' }, transitionScreen: { ruleKey: 'system:transition-screen', parameters: { screenId: '3' } } }),
    transition('31', 'Close', 'GLOBAL', '10013', { validators: [OTHER_APP] }),
    transition('41', 'Reopen', 'DIRECTED', '10010', { links: [{ fromPort: 0, fromStatusReference: '10012', toPort: 1 }] }),
  ],
  ...more,
});
const ours = (id = 'any') => ({ id, ruleKey: 'forge:expression-validator', parameters: { key: ARI, config: '{}', disabled: 'false', tag: '' } });

/** A Jira response, as Forge's requestJira gives it. */
const res = (body, status = 200) => ({ ok: status < 400, status, json: async () => structuredClone(body), text: async () => JSON.stringify(body) });

function adminAnswer(path) {
  const lacking = new Set(admin ? [] : ['ADMINISTER']);
  const query = new URLSearchParams(String(path).split('?')[1]);
  if (!query.get('projectKey') && !query.get('issueKey')) {
    const key = query.get('permissions');
    return res({ permissions: { [key]: { key, havePermission: !lacking.has(key) } } });
  }
  return mypermissions(path, lacking);
}

/** The fake site: each request noted in `sent`, answered from `site`, or by `site.fail['METHOD /path']`. */
async function jira(path, opts = {}, who) {
  const [where, query = ''] = String(path).split('?');
  const method = opts.method ?? 'GET';
  const body = opts.body ? JSON.parse(opts.body) : undefined;
  sent.push({ who, method, where, query, body, headers: opts.headers });
  const failure = site.fail[`${method} ${where}`];
  if (failure) return typeof failure === 'function' ? failure() : res(failure.body ?? {}, failure.status);
  if (method === 'GET' && where === '/rest/api/3/project/search') return res({ values: site.projects, isLast: true });
  const issue = /^\/rest\/api\/3\/issue\/([^/]+)$/.exec(where);
  if (method === 'GET' && issue && site.issues[issue[1]]) return res({ key: issue[1], fields: site.issues[issue[1]] });
  if (method === 'GET' && where === `/rest/api/3/project/${site.project.key}`) return res(site.project);
  if (method === 'GET' && where.startsWith('/rest/api/3/project/')) return res({ errorMessages: ['No project could be found with key.'] }, 404);
  if (method === 'POST' && where === '/rest/api/3/workflows') {
    const ids = body.workflowIds ?? [...new Set(body.projectAndIssueTypes.map((p) => site.byType[p.issueTypeId]))];
    // with a status no workflow sent back uses, as when another workflow read is left as it is
    return res({ statuses: [...STATUSES, ...site.statuses, UNUSED], workflows: site.workflows.filter((w) => ids.includes(w.id)) });
  }
  const usages = /^\/rest\/api\/3\/workflow\/([^/]+)\/projectUsages$/.exec(where);
  if (method === 'GET' && usages) {
    const ids = site.usages[decodeURIComponent(usages[1])] ?? [site.project.id];
    return res({ workflowId: usages[1], projects: { values: ids.map((id) => ({ id })), ...(site.morePages ? { nextPageToken: 'eyJvIjoyfQ==' } : {}) } });
  }
  if (method === 'GET' && where === '/rest/api/3/workflows/capabilities') return res({ editorScope: 'GLOBAL', forgeRules: site.forgeRules, systemRules: [] });
  if (method === 'POST' && where === '/rest/api/3/workflows/update') {
    for (const update of body.workflows) {
      const i = site.workflows.findIndex((w) => w.id === update.id);
      const { changeSummary, ...rest } = update;
      // Jira gives each new rule an ID of its own
      const transitions = rest.transitions.map((t) => ({ ...t, validators: t.validators.map((v, j) => ({ id: `${t.id}-${j}`, ...v })) }));
      site.workflows[i] = { ...site.workflows[i], ...rest, transitions, version: { ...rest.version, versionNumber: rest.version.versionNumber + 1 } };
    }
    return res({ statuses: body.statuses, workflows: site.workflows.filter((w) => body.workflows.some((u) => u.id === w.id)), ...(site.taskId ? { taskId: site.taskId } : {}) });
  }
  return res({ errorMessages: [`the fake site does not know ${method} ${where}`] }, 500);
}

const PROJECT = { id: '10000', key: 'INC', name: 'Incidents', style: 'classic',
  issueTypes: [{ id: '10001', name: 'Incident', subtask: false }, { id: '10002', name: 'Task', subtask: false },
    { id: '10003', name: 'Incident subtask', subtask: true }] };

beforeEach(() => {
  store.clear();
  sent = [];
  admin = true;
  kvsSet = setIn(store);
  site = {
    project: structuredClone(PROJECT), workflows: [incidentWorkflow()], byType: { 10001: 'wf-inc' }, usages: {}, morePages: false,
    forgeRules: [{ id: OTHER_ARI, name: 'Linked issues', ruleKey: 'forge:expression-validator', ruleType: 'Validator' },
      { id: ARI, name: 'Sherlog fix check', ruleKey: 'forge:expression-validator', ruleType: 'Validator', description: 'An incident Sherlog answered' },
      { id: ARI.replace('sherlog-fix-gate', 'sherlog-fix-gate-condition'), name: 'Not ours', ruleKey: 'forge:expression-condition', ruleType: 'Condition' }],
    projects: [], issues: {}, fail: {}, taskId: null, statuses: [],
  };
});

const updates = () => sent.filter((s) => s.where === '/rest/api/3/workflows/update');
const workflowNow = () => site.workflows.find((w) => w.id === 'wf-inc');
const without = (o, ...keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

// --- who may ---------------------------------------------------------------------------------------------------

test('only a Jira admin can list, add or remove the gate, and nothing is asked of the workflows for anyone else', async () => {
  admin = false;
  assert.deepEqual(await call('gate:projects'), { error: 'Only a Jira admin can add the resolve gate.' });
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { error: 'Only a Jira admin can add the resolve gate.' });
  assert.deepEqual(await call('gate:remove'), { error: 'Only a Jira admin can remove the resolve gate.' });
  assert.deepEqual(sent, []);
  assert.equal(store.size, 0);
});

// --- finding the project ----------------------------------------------------------------------------------------

test('the projects offered are those with a work type Sherlog takes for incidents, asked as the admin, with their kind', async (t) => {
  site.projects = [
    { id: '1', key: 'APP', name: 'App', style: 'classic', issueTypes: [{ id: '1', name: 'Bug' }, { id: '2', name: 'Incident subtask', subtask: true }] },
    { id: '2', key: 'INC', name: 'Incidents', style: 'classic', issueTypes: PROJECT.issueTypes },
    { id: '3', key: 'OPS', name: 'Ops', style: 'next-gen', issueTypes: [{ id: '9', name: 'Major incident' }] },
    { id: '4', key: 'NIT', name: 'No types' },
  ];
  assert.deepEqual(await call('gate:projects'), { projects: [
    { label: 'Incidents (INC), company-managed', value: 'INC' }, { label: 'Ops (OPS), team-managed', value: 'OPS' }] });
  assert.deepEqual(sent.map((s) => [s.who, s.where, s.query, s.headers.Accept]), [['user', '/rest/api/3/project/search', 'expand=issueTypes&orderBy=name&maxResults=100', 'application/json']]);
  site.fail['GET /rest/api/3/project/search'] = { status: 503 };
  assert.deepEqual(await call('gate:projects'), { error: 'Jira answered 503 when Sherlog asked for your projects. Try again in a minute.' });
  const logged = t.mock.method(console, 'error', () => {});
  site.fail['GET /rest/api/3/project/search'] = () => { throw new Error('socket hang up'); };
  assert.deepEqual(await call('gate:projects'), { error: 'Sherlog could not ask Jira for your projects just now. Try again in a minute.' });
  assert.equal(logged.mock.callCount(), 1);
  assert.equal(logged.mock.calls[0].arguments[0], 'sherlog incident projects failed');
});

// --- adding ----------------------------------------------------------------------------------------------------

test("adding the gate puts Sherlog's validator on each transition into Done of the incident workflow, as the app, and changes nothing else", async () => {
  const before = incidentWorkflow();
  const added = await call('gate:add', { project: 'INC' });
  assert.deepEqual(without(added, 'gate'), { done: 'added', project: 'INC',
    changed: [{ workflow: 'Incident workflow', transitions: ['Resolve', 'Close'] }], kept: [] });
  // asked as the app, in this order: the project, its incident work type's workflow, who else uses it, what Jira offers, the change
  assert.deepEqual(sent.map((s) => [s.who, s.method, s.where, s.query]), [
    ['app', 'GET', '/rest/api/3/project/INC', ''],
    ['app', 'POST', '/rest/api/3/workflows', ''],
    ['app', 'GET', '/rest/api/3/workflow/wf-inc/projectUsages', 'maxResults=50'],
    ['app', 'GET', '/rest/api/3/workflows/capabilities', 'workflowId=wf-inc'],
    ['app', 'POST', '/rest/api/3/workflows/update', ''],
  ]);
  assert.deepEqual(sent[1].body, { projectAndIssueTypes: [{ projectId: '10000', issueTypeId: '10001' }] }, 'the incident type alone: not Task, not a subtask');
  assert.deepEqual(sent.map((s) => s.headers), [{ Accept: 'application/json', 'Content-Type': 'application/json' },
    ...[0, 1, 2, 3].map(() => ({ Accept: 'application/json', 'Content-Type': 'application/json' }))], 'JSON asked for, and sent');
  assert.equal(GATE_KEY, 'gate:installed', 'the key settings:get reads');
  const [update] = updates();
  assert.deepEqual(update.body.statuses, STATUSES, 'the statuses the workflow uses, as Jira gave them, and no other');
  assert.equal(update.body.workflows.length, 1);
  const sentWorkflow = update.body.workflows[0];
  assert.equal(sentWorkflow.changeSummary, 'Sherlog added its fix check validator to Resolve, Close.');
  assert.deepEqual(without(sentWorkflow, 'transitions', 'changeSummary'), without(before, 'transitions', 'name', 'isEditable', 'scope'));
  // every transition as read, but the two into Done, which gain one validator each after their own
  const [resolve, close] = [sentWorkflow.transitions[2], sentWorkflow.transitions[3]];
  assert.deepEqual(sentWorkflow.transitions.filter((t) => !['21', '31'].includes(t.id)), before.transitions.filter((t) => !['21', '31'].includes(t.id)));
  assert.deepEqual(without(resolve, 'validators'), without(before.transitions[2], 'validators'));
  assert.deepEqual(without(close, 'validators'), without(before.transitions[3], 'validators'));
  assert.deepEqual(resolve.validators.slice(0, 1), [PERMISSION]);
  assert.deepEqual(close.validators.slice(0, 1), [OTHER_APP]);
  for (const t of [resolve, close]) {
    assert.equal(t.validators.length, 2);
    const { ruleKey, parameters } = t.validators[1];
    assert.equal(ruleKey, 'forge:expression-validator');
    assert.deepEqual(without(parameters, 'id'), { key: ARI, config: '{}', disabled: 'false', tag: '' });
    assert.match(parameters.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  }
  assert.notEqual(resolve.validators[1].parameters.id, close.validators[1].parameters.id);
  // what Sherlog keeps, to say what it did and to undo only that
  assert.deepEqual(without(store.get(GATE_KEY), 'at'), { projectKey: 'INC', projectId: '10000', issueTypes: ['10001'], ari: ARI,
    workflows: [{ id: 'wf-inc', name: 'Incident workflow', transitions: [{ id: '21', name: 'Resolve' }, { id: '31', name: 'Close' }] }] });
  assert.ok(Math.abs(store.get(GATE_KEY).at - Date.now()) < 5000);
  assert.deepEqual(added.gate, store.get(GATE_KEY));
});

test('a second click finds the gate already there and changes nothing', async () => {
  await call('gate:add', { project: 'INC' });
  const kept = store.get(GATE_KEY);
  sent = [];
  const again = await call('gate:add', { project: 'INC' });
  assert.deepEqual(again, { done: 'already', project: 'INC', changed: [], kept: [{ workflow: 'Incident workflow', transitions: ['Resolve', 'Close'] }], gate: kept });
  assert.deepEqual(updates(), []);
  assert.deepEqual(store.get(GATE_KEY), kept);
});

test('a validator added by hand is left alone and not counted as Sherlog\'s: only the missing one is added, and only it can be removed', async () => {
  site.workflows[0].transitions[3].validators.push(ours('hand'));
  const added = await call('gate:add', { project: 'INC' });
  assert.deepEqual(without(added, 'gate'), { done: 'added', project: 'INC',
    changed: [{ workflow: 'Incident workflow', transitions: ['Resolve'] }], kept: [{ workflow: 'Incident workflow', transitions: ['Close'] }] });
  assert.equal(updates()[0].body.workflows[0].changeSummary, 'Sherlog added its fix check validator to Resolve.');
  assert.deepEqual(updates()[0].body.workflows[0].transitions[3].validators, [OTHER_APP, ours('hand')]);
  assert.deepEqual(store.get(GATE_KEY).workflows[0].transitions, [{ id: '21', name: 'Resolve' }]);
  // all there by hand, with nothing kept: already there, and Sherlog keeps no record of a change it did not make
  store.clear();
  site.workflows = [incidentWorkflow()];
  for (const t of site.workflows[0].transitions.slice(2, 4)) t.validators.push(ours('hand'));
  sent = [];
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { done: 'already', project: 'INC', changed: [],
    kept: [{ workflow: 'Incident workflow', transitions: ['Resolve', 'Close'] }], gate: null });
  assert.equal(store.has(GATE_KEY), false);
  assert.deepEqual(updates(), []);
});

test('a transition into Done added later is gated on the next click, and Sherlog remembers both changes', async () => {
  await call('gate:add', { project: 'INC' });
  site.workflows[0].transitions.push(transition('51', 'Mitigated', 'GLOBAL', '10012'));
  const again = await call('gate:add', { project: 'INC' });
  assert.deepEqual(without(again, 'gate'), { done: 'added', project: 'INC', changed: [{ workflow: 'Incident workflow', transitions: ['Mitigated'] }],
    kept: [{ workflow: 'Incident workflow', transitions: ['Resolve', 'Close'] }] });
  assert.deepEqual(store.get(GATE_KEY).workflows, [{ id: 'wf-inc', name: 'Incident workflow',
    transitions: [{ id: '21', name: 'Resolve' }, { id: '31', name: 'Close' }, { id: '51', name: 'Mitigated' }] }]);
});

// statuses in the Done category that close an incident without resolving it, as Jira Service Management names them
const closing = (id, name) => ({ id, name, statusCategory: 'DONE', statusReference: id, scope: { type: 'GLOBAL' }, description: '' });
const FALSE_ALARM = [closing('10020', 'Canceled'), closing('10021', "Won't Do"), closing('10022', 'Declined'), closing('10023', 'Rejected'),
  closing('10024', 'Duplicate'), closing('10025', 'Cancelled'), closing('10026', 'WON’T FIX')];

test('a transition that closes a false alarm is never gated, by its own name or its status\'s, and the answer names each one left alone', async () => {
  site.statuses = FALSE_ALARM;
  site.workflows[0].statuses.push(...FALSE_ALARM.map((st) => ({ statusReference: st.statusReference, layout: { x: 0, y: 0 }, properties: {}, deprecated: false })));
  site.workflows[0].transitions.push(
    transition('51', 'Cancel', 'GLOBAL', '10013'), // into Closed, but named Cancel
    transition('52', 'CLOSE AS DUPLICATE', 'GLOBAL', '10012'),
    transition('53', 'Canceled by requester', 'GLOBAL', '10012'),
    transition('54', 'Rejected', 'GLOBAL', '10013'),
    ...FALSE_ALARM.map((s, i) => transition(String(60 + i), `Close ${i}`, 'GLOBAL', s.statusReference)), // by the status's name alone
  );
  const added = await call('gate:add', { project: 'INC' });
  const leftAlone = [{ workflow: 'Incident workflow', transitions: ['Cancel', 'CLOSE AS DUPLICATE', 'Canceled by requester', 'Rejected',
    ...FALSE_ALARM.map((_, i) => `Close ${i}`)] }];
  assert.deepEqual(without(added, 'gate'), { done: 'added', project: 'INC',
    changed: [{ workflow: 'Incident workflow', transitions: ['Resolve', 'Close'] }], kept: [], leftAlone });
  const sentWorkflow = updates()[0].body.workflows[0];
  assert.deepEqual(sentWorkflow.transitions.filter((t) => Number(t.id) > 50).map((t) => t.validators), Array(11).fill([]), 'not one of them gated');
  assert.equal(sentWorkflow.changeSummary, 'Sherlog added its fix check validator to Resolve, Close.');
  assert.deepEqual(store.get(GATE_KEY).workflows[0].transitions, [{ id: '21', name: 'Resolve' }, { id: '31', name: 'Close' }]);
  assert.deepEqual(updates()[0].body.statuses.map((s) => s.name), ['Open', 'Work in progress', 'Resolved', 'Closed', ...FALSE_ALARM.map((s) => s.name)]);
  // the next click says the same, and changes nothing
  assert.deepEqual(without(await call('gate:add', { project: 'INC' }), 'gate'), { done: 'already', project: 'INC', changed: [],
    kept: [{ workflow: 'Incident workflow', transitions: ['Resolve', 'Close'] }], leftAlone });
  assert.equal(updates().length, 1);
});

test('a workflow whose every transition into Done closes a false alarm is refused: there is nothing to gate', async () => {
  site.statuses = FALSE_ALARM.slice(0, 1);
  site.workflows = [incidentWorkflow({ transitions: [transition('51', 'Cancel', 'GLOBAL', '10013'), transition('52', 'Withdraw', 'GLOBAL', '10020'),
    transition('11', 'Start work', 'DIRECTED', '10011')] })];
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { refused: '"Incident workflow" has no transition that resolves an incident: '
    + "its transitions into the Done category (Cancel, Withdraw) close it as cancelled, declined, rejected, won't do or a duplicate, "
    + 'which the gate leaves alone. Sherlog changed nothing.' });
  assert.deepEqual(updates(), []);
});

test('each incident work type with a workflow of its own is gated, in one change; a workflow shared by two of them once', async () => {
  site.project.issueTypes.push({ id: '10004', name: 'Major Incident', subtask: false }, { id: '10005', name: 'Post-incident review', subtask: false });
  site.byType = { 10001: 'wf-inc', 10004: 'wf-major', 10005: 'wf-inc' };
  site.workflows.push(incidentWorkflow({ id: 'wf-major', name: 'Major incident workflow',
    transitions: [transition('61', 'Mitigated', 'GLOBAL', '10012'), transition('71', 'Back', 'GLOBAL', '10010')] }));
  const added = await call('gate:add', { project: 'INC' });
  assert.deepEqual(added.changed, [{ workflow: 'Incident workflow', transitions: ['Resolve', 'Close'] },
    { workflow: 'Major incident workflow', transitions: ['Mitigated'] }]);
  assert.deepEqual(sent[1].body.projectAndIssueTypes.map((p) => p.issueTypeId), ['10001', '10004', '10005']);
  assert.equal(updates().length, 1);
  assert.deepEqual(updates()[0].body.workflows.map((w) => w.id), ['wf-inc', 'wf-major']);
  assert.deepEqual(store.get(GATE_KEY).issueTypes, ['10001', '10004', '10005']);
  assert.deepEqual(store.get(GATE_KEY).workflows.map((w) => w.id), ['wf-inc', 'wf-major']);
  // removed from both, each found by its own ID, whatever order Jira lists them in
  site.workflows.reverse();
  assert.deepEqual((await call('gate:remove')).changed, [{ workflow: 'Incident workflow', transitions: ['Resolve', 'Close'] },
    { workflow: 'Major incident workflow', transitions: ['Mitigated'] }]);
  site.fail['POST /rest/api/3/workflows/update'] = { status: 400 };
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { error: 'Jira answered 400 to Sherlog\'s request for an update of '
    + '"Major incident workflow", "Incident workflow". Nothing was changed.' });
});

test("a workflow whose every transition into Done has Sherlog's validator by hand is neither sent nor noted as Sherlog's", async () => {
  site.project.issueTypes.push({ id: '10004', name: 'Major Incident', subtask: false });
  site.byType = { 10001: 'wf-inc', 10004: 'wf-major' };
  site.workflows.push(incidentWorkflow({ id: 'wf-major', name: 'Major incident workflow',
    transitions: [transition('61', 'Mitigated', 'GLOBAL', '10012', { validators: [ours('hand')] })] }));
  const added = await call('gate:add', { project: 'INC' });
  assert.deepEqual(added.kept, [{ workflow: 'Major incident workflow', transitions: ['Mitigated'] }]);
  assert.deepEqual(updates()[0].body.workflows.map((w) => w.id), ['wf-inc']);
  assert.deepEqual(store.get(GATE_KEY).workflows.map((w) => w.id), ['wf-inc']);
});

test("only Sherlog's validator counts as Sherlog's: not another rule keyed by its ARI, nor a Forge validator with no parameters", async () => {
  const lookalike = { id: 'r-9', ruleKey: 'forge:expression-condition', parameters: { key: ARI } };
  const bare = { id: 'r-8', ruleKey: 'forge:expression-validator' };
  site.workflows[0].transitions[2].validators.push(lookalike);
  site.workflows[0].transitions[3].validators.push(bare);
  const added = await call('gate:add', { project: 'INC' });
  assert.deepEqual(added.changed, [{ workflow: 'Incident workflow', transitions: ['Resolve', 'Close'] }]);
  const sentWorkflow = updates()[0].body.workflows[0];
  assert.deepEqual(sentWorkflow.transitions[2].validators.slice(0, 2), [PERMISSION, lookalike]);
  assert.deepEqual(sentWorkflow.transitions[3].validators.slice(0, 2), [OTHER_APP, bare]);
  await call('gate:remove');
  const removed = updates()[1].body.workflows[0];
  assert.deepEqual([removed.transitions[2].validators, removed.transitions[3].validators], [[PERMISSION, lookalike], [OTHER_APP, bare]]);
});

test("a team-managed project's workflow is its own: no one else to ask about, and it is gated the same way", async () => {
  site.project.style = 'next-gen';
  site.workflows = [incidentWorkflow({ scope: { type: 'PROJECT', project: { id: '10000' } } })];
  const added = await call('gate:add', { project: 'INC' });
  assert.equal(added.done, 'added');
  assert.ok(!sent.some((s) => s.where.endsWith('/projectUsages')));
  // a project-scoped workflow of another project is never edited for this one
  store.clear();
  site.workflows = [incidentWorkflow({ scope: { type: 'PROJECT', project: { id: '20000' } } })];
  sent = [];
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { refused: '"Incident workflow" belongs to another project, so Sherlog will not edit it for INC.' });
  site.workflows = [incidentWorkflow({ scope: { type: 'PROJECT' } })]; // which project, not said
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { refused: '"Incident workflow" belongs to another project, so Sherlog will not edit it for INC.' });
  assert.deepEqual(updates(), []);
});

test("Jira's background task for the change is passed on, so the admin knows it is still being applied", async () => {
  site.taskId = '10050';
  assert.equal((await call('gate:add', { project: 'INC' })).taskId, '10050');
});

// --- refusing ----------------------------------------------------------------------------------------------------

const SHARED = '"Incident workflow" is also used by other projects, so adding the gate would change how their work items '
  + 'resolve. Sherlog changed nothing. Give INC\'s incident work type a workflow of its own (copy this one in the workflow '
  + 'editor and assign the copy in INC\'s workflow scheme), then click again, or add the gate by hand.';

test('a workflow shared with another project is refused in words, and nothing is changed', async () => {
  site.usages['wf-inc'] = ['10000', '10100'];
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { refused: SHARED });
  site.usages['wf-inc'] = ['10100']; // listed for the other project alone: still not INC's own
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { refused: SHARED });
  site.usages['wf-inc'] = ['10000'];
  site.morePages = true; // more projects than one page holds
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { refused: SHARED });
  assert.deepEqual(updates(), []);
  assert.equal(store.has(GATE_KEY), false);
  assert.deepEqual(workflowNow(), incidentWorkflow());
});

test("a system or read-only workflow is refused before anyone else's use of it is asked about", async () => {
  const READ_ONLY = '"jira" is a workflow Jira does not let anyone edit, such as its built-in one. Sherlog changed nothing. '
    + 'Give INC\'s incident work type a copy of it (copy it in the workflow editor and assign the copy in INC\'s workflow '
    + 'scheme), then click again.';
  site.workflows = [incidentWorkflow({ name: 'jira', isEditable: false })];
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { refused: READ_ONLY });
  site.workflows = [incidentWorkflow({ name: 'jira', isEditable: undefined })]; // Jira does not say it can be edited
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { refused: READ_ONLY });
  assert.ok(!sent.some((s) => s.where.endsWith('/projectUsages') || s.where.endsWith('/update')));
});

test('a refusal for any one workflow changes none of them', async () => {
  site.project.issueTypes.push({ id: '10004', name: 'Major Incident', subtask: false });
  site.byType = { 10001: 'wf-inc', 10004: 'wf-major' };
  site.workflows.push(incidentWorkflow({ id: 'wf-major', name: 'Major incident workflow' }));
  site.usages['wf-major'] = ['10000', '10100'];
  assert.match((await call('gate:add', { project: 'INC' })).refused, /^"Major incident workflow" is also used by other projects/);
  assert.deepEqual(updates(), []);
});

test('a project with no incident work type, no transition into Done, or no Sherlog validator on offer is refused in words', async () => {
  site.project.issueTypes = [{ id: '10002', name: 'Task', subtask: false }, { id: '10003', name: 'Incident subtask', subtask: true }];
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { refused: 'INC has no work type Sherlog takes for incidents (one '
    + 'whose name says incident), so there is no workflow to gate. Pick the project your incidents are filed in.' });
  site.project = structuredClone(PROJECT);
  site.workflows = [incidentWorkflow({ transitions: incidentWorkflow().transitions.filter((t) => ['1', '11', '41'].includes(t.id)) })];
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { refused: '"Incident workflow" has no transition into a status '
    + 'in the Done category, so there is nothing to gate. Sherlog changed nothing.' });
  site.workflows = [incidentWorkflow()];
  site.forgeRules = site.forgeRules.filter((r) => r.id !== ARI);
  const NOT_OFFERED = 'Jira does not offer Sherlog fix check on "Incident workflow", so Sherlog changed nothing. If you have '
    + 'just updated Sherlog, a site admin may still need to approve its new version.';
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { refused: NOT_OFFERED });
  site.forgeRules = [{ id: ARI, ruleKey: 'forge:expression-condition', ruleType: 'Condition' }];
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { refused: NOT_OFFERED });
  site.forgeRules = [{ id: ARI, ruleType: 'Validator' }, { id: ARI.replace('5d1c', '7a7a'), ruleType: 'Validator' }];
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { refused: 'Two apps on this site offer Sherlog fix check (both of '
    + 'Sherlog\'s editions?), so Sherlog cannot tell which is itself and changed nothing. Add the gate by hand, or uninstall one.' });
  assert.deepEqual(updates(), []);
});

test('no project, a key that cannot be one, or a project that is not there is refused before any workflow is read', async () => {
  for (const project of [undefined, '', 'inc', 'INC-1', 'INC/../..']) {
    assert.deepEqual(await call('gate:add', { project }), { refused: 'Pick the project your incidents are filed in.' });
  }
  assert.deepEqual(sent, []);
  assert.deepEqual(await defs['gate:add']({ context: {} }), { refused: 'Pick the project your incidents are filed in.' }, 'no payload');
  assert.deepEqual(sent, []);
  assert.deepEqual(await call('gate:add', { project: 'NOPE' }), { error: 'Jira answered 404 to Sherlog\'s request for the project NOPE: No '
    + 'project could be found with key. Nothing was changed.' });
});

test('with the gate on for one project, adding it to another is refused until it is removed there', async () => {
  store.set(GATE_KEY, { projectKey: 'OPS', projectId: '1', issueTypes: [], ari: ARI, workflows: [] });
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { refused: 'The gate is on for OPS. Remove it there first: Sherlog '
    + 'keeps track of one project\'s gate.' });
  assert.deepEqual(sent, []);
});

test("an answer with fields left out is read as empty, never as a gate already there", async () => {
  site.project = { id: '10000', key: 'INC', name: 'Incidents' }; // no issueTypes
  assert.match((await call('gate:add', { project: 'INC' })).refused, /^INC has no work type Sherlog takes for incidents/);
  site.project = structuredClone(PROJECT);
  site.fail['POST /rest/api/3/workflows'] = { status: 200, body: {} }; // no workflows, no statuses
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { refused: 'Jira gave no workflow for INC\'s incident work type, so '
    + 'there is nothing to gate. Sherlog changed nothing.' });
  site.fail['POST /rest/api/3/workflows'] = { status: 200, body: { workflows: [incidentWorkflow({ transitions: undefined })] } };
  assert.match((await call('gate:add', { project: 'INC' })).refused, /^"Incident workflow" has no transition into a status in the Done category/);
  delete site.fail['POST /rest/api/3/workflows'];
  site.fail['GET /rest/api/3/workflows/capabilities'] = { status: 200, body: {} };
  assert.match((await call('gate:add', { project: 'INC' })).refused, /^Jira does not offer Sherlog fix check on "Incident workflow"/);
  delete site.fail['GET /rest/api/3/workflows/capabilities'];
  // no projects listed: Sherlog cannot tell the workflow is INC's alone
  for (const body of [{}, { projects: {} }]) {
    site.fail['GET /rest/api/3/workflow/wf-inc/projectUsages'] = { status: 200, body };
    assert.deepEqual(await call('gate:add', { project: 'INC' }), { refused: 'Jira did not say which projects use "Incident workflow", so Sherlog changed nothing.' });
  }
  delete site.fail['GET /rest/api/3/workflow/wf-inc/projectUsages'];
  assert.deepEqual(updates(), []);
  // no scope said: asked about like any company-managed workflow; a transition into Done without a validators list:
  // gated, with Sherlog's alone; and an update Jira answers with nothing: still noted
  delete site.workflows[0].scope;
  delete site.workflows[0].transitions[3].validators;
  site.fail['POST /rest/api/3/workflows/update'] = () => res(null);
  const added = await call('gate:add', { project: 'INC' });
  assert.ok(sent.some((s) => s.where === '/rest/api/3/workflow/wf-inc/projectUsages'));
  assert.equal(added.taskId, undefined);
  assert.ok(store.has(GATE_KEY));
  assert.equal(added.done, 'added');
  assert.deepEqual(updates()[0].body.workflows[0].transitions[3].validators.map((v) => v.parameters.key), [ARI]);
  assert.equal(updates().length, 1);
});

test('removing reads a sparse answer as nothing left to take off', async () => {
  await call('gate:add', { project: 'INC' });
  site.fail['POST /rest/api/3/workflows'] = { status: 200, body: {} };
  assert.deepEqual(await call('gate:remove'), { done: 'gone', project: 'INC', changed: [], gate: null });
  delete site.fail['POST /rest/api/3/workflows'];
  assert.equal((await call('gate:add', { project: 'INC' })).done, 'already', 'the validators are still there');
  store.set(GATE_KEY, { projectKey: 'INC', projectId: '10000', issueTypes: ['10001'], ari: ARI, at: 1,
    workflows: [{ id: 'wf-inc', name: 'Incident workflow', transitions: [{ id: '21', name: 'Resolve' }] }] });
  site.fail['POST /rest/api/3/workflows'] = { status: 200, body: { workflows: [incidentWorkflow({ transitions: [
    transition('21', 'Resolve', 'DIRECTED', '10012', { validators: undefined })] })] } };
  assert.deepEqual(await call('gate:remove'), { done: 'gone', project: 'INC', changed: [], gate: null });
});

test("a workflow gated before, with nothing new to add, stays in Sherlog's record when another one gains the gate", async () => {
  await call('gate:add', { project: 'INC' });
  site.project.issueTypes.push({ id: '10004', name: 'Major Incident', subtask: false });
  site.byType = { 10001: 'wf-inc', 10004: 'wf-major' };
  site.workflows.push(incidentWorkflow({ id: 'wf-major', name: 'Major incident workflow', transitions: [transition('61', 'Mitigated', 'GLOBAL', '10012')] }));
  const added = await call('gate:add', { project: 'INC' });
  assert.deepEqual([added.changed, added.kept], [[{ workflow: 'Major incident workflow', transitions: ['Mitigated'] }],
    [{ workflow: 'Incident workflow', transitions: ['Resolve', 'Close'] }]]);
  assert.deepEqual(updates().at(-1).body.workflows.map((w) => w.id), ['wf-major'], 'only the workflow that changes is sent');
  assert.deepEqual(store.get(GATE_KEY).workflows.map((w) => [w.id, w.transitions.map((t) => t.name)]),
    [['wf-inc', ['Resolve', 'Close']], ['wf-major', ['Mitigated']]]);
  assert.deepEqual(store.get(GATE_KEY).issueTypes, ['10001', '10004']);
});

test('projects Jira lists without values, and a failure that is not an Error, are still said in words', async (t) => {
  t.mock.method(console, 'error', () => {});
  site.fail['GET /rest/api/3/project/search'] = { status: 200, body: {} };
  assert.deepEqual(await call('gate:projects'), { projects: [] });
  site.fail = { 'GET /rest/api/3/project/INC': () => Promise.reject('timed out') };
  assert.match((await call('gate:add', { project: 'INC' })).error, /^Sherlog lost touch with Jira \(timed out\), so it cannot tell/);
});

// --- Jira failing ----------------------------------------------------------------------------------------------

test('each Jira failure is said in words, with what Sherlog was doing, and nothing is kept', async () => {
  const cases = [
    ['POST /rest/api/3/workflows', { status: 403 }, 'Jira refused (403) Sherlog\'s request for the workflows of INC\'s incident work '
      + 'type. Sherlog needs Jira\'s "Manage Jira global settings" permission, which a site admin approves when updating the '
      + 'app. Nothing was changed: until then, add the gate by hand.'],
    ['GET /rest/api/3/workflow/wf-inc/projectUsages', { status: 401 }, 'Jira refused (401) Sherlog\'s request for the projects that use '
      + '"Incident workflow". Sherlog needs Jira\'s "Manage Jira global settings" permission, which a site admin approves when '
      + 'updating the app. Nothing was changed: until then, add the gate by hand.'],
    ['GET /rest/api/3/workflows/capabilities', { status: 500, body: { errorMessages: [] } }, 'Jira answered 500 to Sherlog\'s request '
      + 'for the validators Jira offers on "Incident workflow". Nothing was changed.'],
    ['POST /rest/api/3/workflows/update', { status: 409, body: { errorMessages: ['Other workflow updates are in progress.'] } },
      'Jira is busy with another workflow change (409), so nothing was changed. Try again in a minute.'],
    ['POST /rest/api/3/workflows/update', { status: 400, body: { errorMessages: ['Invalid request payload.'], errors: { transitions: 'Rule is not valid.' } } },
      'Jira answered 400 to Sherlog\'s request for an update of "Incident workflow": Invalid request payload. Rule is not valid. Nothing was changed.'],
    ['POST /rest/api/3/workflows/update', { status: 400, body: { errors: { statuses: 'A status is missing' } } },
      'Jira answered 400 to Sherlog\'s request for an update of "Incident workflow": A status is missing. Nothing was changed.'],
    ['GET /rest/api/3/project/INC', { status: 502, body: 'not json' }, 'Jira answered 502 to Sherlog\'s request for the project INC. Nothing was changed.'],
    ['GET /rest/api/3/project/INC', () => ({ ok: false, status: 500, json: async () => null }),
      'Jira answered 500 to Sherlog\'s request for the project INC. Nothing was changed.'],
  ];
  for (const [at, failure, words] of cases) {
    site.fail = { [at]: failure };
    assert.deepEqual(await call('gate:add', { project: 'INC' }), { error: words }, at);
  }
  assert.equal(store.has(GATE_KEY), false);
  assert.deepEqual(workflowNow(), incidentWorkflow());
});

test("Jira's own words are cut short, and a body that is not JSON is left out", async () => {
  site.fail = { 'POST /rest/api/3/workflows/update': { status: 400, body: { errorMessages: ['x'.repeat(400)] } } };
  const { error } = await call('gate:add', { project: 'INC' });
  assert.equal(error, `Jira answered 400 to Sherlog's request for an update of "Incident workflow": ${'x'.repeat(299)}…. Nothing was changed.`);
  site.fail = { 'POST /rest/api/3/workflows/update': { status: 400, body: { errorMessages: ['y'.repeat(300)] } } };
  assert.equal((await call('gate:add', { project: 'INC' })).error,
    `Jira answered 400 to Sherlog's request for an update of "Incident workflow": ${'y'.repeat(300)}. Nothing was changed.`, 'exactly 300: whole');
  site.fail = { 'POST /rest/api/3/workflows/update': () => ({ ok: false, status: 400, json: async () => { throw new SyntaxError('bad'); } }) };
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { error: 'Jira answered 400 to Sherlog\'s request for an update of "Incident workflow". Nothing was changed.' });
});

test('losing touch with Jira says the click can be repeated, since Sherlog reads the workflow before each change', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  site.fail = { 'POST /rest/api/3/workflows/update': () => { throw new Error('socket hang up'); } };
  const LOST = 'Sherlog lost touch with Jira (socket hang up), so it cannot tell whether the workflow changed. Click again: '
    + 'Sherlog reads the workflow first and changes only what is still to do.';
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { error: LOST });
  assert.deepEqual(await call('gate:remove'), { refused: 'Sherlog has not added the gate, so it has nothing of its own to remove. '
    + 'A gate added by hand is removed in the workflow editor.' });
  store.set(GATE_KEY, { projectKey: 'INC', projectId: '10000', issueTypes: ['10001'], ari: ARI,
    workflows: [{ id: 'wf-inc', name: 'Incident workflow', transitions: [{ id: '21', name: 'Resolve' }] }] });
  site.workflows[0].transitions[2].validators.push(ours());
  assert.deepEqual(await call('gate:remove'), { error: LOST });
  assert.equal(logged.mock.callCount(), 2);
  assert.match(String(logged.mock.calls[0].arguments[0]), /^sherlog resolve gate setup failed/);
});

test('the gate added but not noted is said plainly: Remove the gate cannot undo what Sherlog did not keep', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  kvsSet = async () => { throw new Error('storage is down'); };
  assert.deepEqual(await call('gate:add', { project: 'INC' }), { error: 'Sherlog added its fix check to "Incident workflow" '
    + 'but could not note it, so Remove the gate cannot undo it. Remove it in the workflow editor if you need to.' });
  assert.equal(logged.mock.calls[0].arguments[0], 'sherlog resolve gate added but not noted');
  assert.equal(workflowNow().transitions[2].validators.length, 2, 'the change itself stands');
});

// --- removing --------------------------------------------------------------------------------------------------

test("removing the gate takes off only Sherlog's own validators, from the transitions it gated, and forgets the change", async () => {
  await call('gate:add', { project: 'INC' });
  // later, an admin adds Sherlog's validator by hand to Reopen; that one is theirs
  site.workflows[0].transitions[4].validators.push(ours('hand'));
  const gated = structuredClone(workflowNow());
  sent = [];
  const removed = await call('gate:remove');
  assert.deepEqual(removed, { done: 'removed', project: 'INC', changed: [{ workflow: 'Incident workflow', transitions: ['Resolve', 'Close'] }], gate: null });
  assert.deepEqual(sent.map((s) => [s.who, s.method, s.where]), [['app', 'POST', '/rest/api/3/workflows'], ['app', 'POST', '/rest/api/3/workflows/update']]);
  assert.deepEqual(sent[0].body, { workflowIds: ['wf-inc'] });
  const sentWorkflow = updates()[0].body.workflows[0];
  assert.equal(sentWorkflow.changeSummary, 'Sherlog removed its fix check validator from Resolve, Close.');
  assert.deepEqual(sentWorkflow.version, gated.version, 'the version just read, so a change made meanwhile is not overwritten');
  assert.deepEqual(sentWorkflow.transitions[2].validators, [gated.transitions[2].validators[0]]);
  assert.deepEqual(sentWorkflow.transitions[3].validators, [gated.transitions[3].validators[0]]);
  assert.deepEqual(sentWorkflow.transitions[4].validators, [ours('hand')], 'the one added by hand stays');
  assert.deepEqual(sentWorkflow.transitions.filter((t) => !['21', '31'].includes(t.id)), gated.transitions.filter((t) => !['21', '31'].includes(t.id)));
  assert.equal(store.has(GATE_KEY), false);
  assert.equal((await call('gate:add', { project: 'INC' })).done, 'added', 'and it can be added again');
});

test('a gate already taken off by hand is forgotten, with nothing changed; a workflow no longer there is skipped', async () => {
  store.set(GATE_KEY, { projectKey: 'INC', projectId: '10000', issueTypes: ['10001'], ari: ARI, at: 1,
    workflows: [{ id: 'wf-inc', name: 'Incident workflow', transitions: [{ id: '21', name: 'Resolve' }] },
      { id: 'wf-gone', name: 'Old workflow', transitions: [{ id: '5', name: 'Done' }] }] });
  assert.deepEqual(await call('gate:remove'), { done: 'gone', project: 'INC', changed: [], gate: null });
  assert.deepEqual(updates(), []);
  assert.equal(store.has(GATE_KEY), false);
});

test("removing refuses a workflow that became read-only, and says Jira's failures in words, keeping the record", async () => {
  await call('gate:add', { project: 'INC' });
  const kept = store.get(GATE_KEY);
  site.workflows[0].isEditable = false;
  assert.deepEqual(await call('gate:remove'), { refused: '"Incident workflow" can no longer be edited, so Sherlog cannot take its '
    + 'validator off. Sherlog changed nothing.' });
  site.workflows[0].isEditable = true;
  site.fail = { 'POST /rest/api/3/workflows': { status: 403 } };
  assert.match((await call('gate:remove')).error, /^Jira refused \(403\) Sherlog's request for the workflows Sherlog gated\. /);
  site.fail = { 'POST /rest/api/3/workflows': { status: 500 } };
  assert.deepEqual(await call('gate:remove'), { error: 'Jira answered 500 to Sherlog\'s request for the workflows Sherlog gated. Nothing was changed.' });
  site.fail = { 'POST /rest/api/3/workflows/update': { status: 409 } };
  assert.deepEqual(await call('gate:remove'), { error: 'Jira is busy with another workflow change (409), so nothing was changed. Try again in a minute.' });
  assert.deepEqual(store.get(GATE_KEY), kept);
  assert.deepEqual(updates().length, 2);
});

test('only a Jira admin can remove the gate, even with one kept', async () => {
  await call('gate:add', { project: 'INC' });
  admin = false;
  sent = [];
  assert.deepEqual(await call('gate:remove'), { error: 'Only a Jira admin can remove the resolve gate.' });
  assert.ok(store.has(GATE_KEY));
  assert.deepEqual(sent.filter((s) => s.who === 'app'), []);
});

// --- the glance ------------------------------------------------------------------------------------------------

test("the glance hears the gate is on only for an incident of a work type Sherlog gated, in its project", async () => {
  assert.deepEqual(await call('gate:glance', {}, 'INC-4'), { on: false });
  assert.deepEqual(sent, [], 'without a gate, Jira is not asked');
  await call('gate:add', { project: 'INC' });
  sent = [];
  site.issues['INC-4'] = { issuetype: { id: '10001', name: 'Incident' }, labels: [] };
  assert.deepEqual(await call('gate:glance', {}, 'INC-4'), { on: true, project: 'INC' });
  assert.deepEqual(sent.map((s) => [s.who, s.where, s.query]), [['app', '/rest/api/3/issue/INC-4', 'fields=issuetype,labels']]);
  site.issues['INC-5'] = { issuetype: { id: '10002', name: 'Task' }, labels: ['incident'] };
  assert.deepEqual(await call('gate:glance', {}, 'INC-5'), { on: false });
  site.issues['INC-42'] = site.issues['INC-4'];
  assert.deepEqual(await call('gate:glance', {}, 'INC-42'), { on: true, project: 'INC' });
  sent = [];
  assert.deepEqual(await call('gate:glance', {}, 'OPS-4'), { on: false });
  assert.deepEqual(await call('gate:glance', {}, 'INCX-4'), { on: false });
  assert.deepEqual(sent, [], 'another project: Jira is not asked');
  assert.deepEqual(await defs['gate:glance']({ context: {} }), { on: false }, 'no work item');
});

test('the glance says nothing of the gate when Jira cannot say what the work item is', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  await call('gate:add', { project: 'INC' });
  site.issues['INC-6'] = {}; // no work type said: not one Sherlog gated
  assert.deepEqual(await call('gate:glance', {}, 'INC-6'), { on: false });
  assert.equal(logged.mock.callCount(), 0);
  site.fail['GET /rest/api/3/issue/INC-4'] = { status: 500 };
  assert.deepEqual(await call('gate:glance', {}, 'INC-4'), { on: false });
  assert.equal(logged.mock.callCount(), 1);
  assert.equal(logged.mock.calls[0].arguments[0], 'sherlog glance could not tell whether the gate covers');
});
