// Fakes of Forge's API shared by the tests of src/index.js (index.test.js, index-actions.test.js,
// index-paths.test.js). Not a test file itself.

/** Forge's `route`: each value URL-encoded, and URLSearchParams kept as they are, as Forge keeps them in a query. */
export const route = (strings, ...values) => strings.reduce((out, s, i) => out + s
  + (i < values.length ? (values[i] instanceof URLSearchParams ? String(values[i]) : encodeURIComponent(values[i])) : ''), '');

/** Jira's answer to mypermissions on a work item or project, shaped as Jira gives it: each permission asked for, held
    unless `lacking` lists it, everywhere ('EDIT_ISSUES') or on one work item or project ('EDIT_ISSUES INC-2'). Null
    for any other request, and for the site-wide ADMINISTER, which tests answer themselves. */
export function mypermissions(path, lacking) {
  const [where, query] = String(path).split('?');
  const asked = new URLSearchParams(query);
  const on = asked.get('issueKey') ?? asked.get('projectKey');
  if (where !== '/rest/api/3/mypermissions' || !on) return null;
  const permissions = Object.fromEntries(asked.get('permissions').split(',')
    .map((key) => [key, { key, havePermission: !lacking.has(key) && !lacking.has(`${key} ${on}`) }]));
  return { ok: true, status: 200, json: async () => ({ permissions }) };
}

/** Forge storage's `set` over a Map, with its option to hand back the value it replaced (in one step, as Forge does). */
export const setIn = (store) => async (key, value, options) => {
  const before = store.get(key);
  store.set(key, structuredClone(value));
  return options?.returnValue === 'PREVIOUS' && before !== undefined ? { key, value: before } : undefined;
};
