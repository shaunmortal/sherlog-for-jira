// Fakes of Forge's API shared by the tests of src/index.js (index.test.js, index-actions.test.js,
// index-paths.test.js). Not a test file itself.

// Forge storage's own condition builders, imported before the tests mock '@forge/kvs', so the code under test builds
// its conditions as it does on Forge
export { Filter, FilterConditions } from '@forge/kvs';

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

/** Forge's custom entity store over a Map, each row kept as `<entity>/<key>`, failing as Forge does: a set with
    keyPolicy FAIL_IF_EXISTS on a row that exists, and a transaction any of whose conditions does not hold on the rows
    as stored, which then writes nothing. Each failure is noted in `failed`. */
export function entityStore(store, failed = []) {
  const at = (entityName, key) => `${entityName}/${key}`;
  const fail = (why) => { failed.push(why); throw new Error(why); };
  const holds = (row, { property, condition, values }) => {
    if (condition !== 'EQUAL_TO') throw new Error(`this fake knows EQUAL_TO only, not ${condition}`);
    return row !== undefined && row[property] === values[0];
  };
  const transact = () => {
    const sets = [];
    const builder = {
      set(key, value, { entityName, conditions }) { sets.push({ key, value, entityName, conditions }); return builder; },
      async execute() {
        for (const { key, entityName, conditions } of sets) {
          if (conditions && !conditions.filters().every((c) => holds(store.get(at(entityName, key)), c))) {
            fail(`a condition on ${entityName}/${key} does not hold`);
          }
        }
        for (const { key, value, entityName } of sets) store.set(at(entityName, key), structuredClone(value));
      },
    };
    return builder;
  };
  const entity = (entityName) => ({
    get: async (key) => structuredClone(store.get(at(entityName, key))),
    async set(key, value, options) {
      if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(at(entityName, key))) fail(`${entityName}/${key} exists`);
      store.set(at(entityName, key), structuredClone(value));
    },
  });
  return { entity, transact };
}

/** Forge storage's key query over a Map, in one page: the keys that begin with the prefix asked for (with
    `WhereConditions: { beginsWith: (prefix) => ({ prefix }) }` in the mock). */
export const queryIn = (store) => () => {
  let prefix = '';
  const query = {
    where(_, cond) { prefix = cond.prefix; return query; },
    limit: () => query,
    cursor: () => query,
    getMany: async () => ({ results: [...store].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value })) }),
  };
  return query;
};
