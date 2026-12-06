// Fakes of Forge's API shared by the tests of src/index.js (index.test.js, index-actions.test.js,
// index-paths.test.js). Not a test file itself.

// Forge storage's own condition builders, imported before the tests mock '@forge/kvs', so the code under test builds
// its conditions as it does on Forge
export { Filter, FilterConditions, Sort, WhereConditions } from '@forge/kvs';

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

/** Forge storage's `set` (or `setSecret`) over a Map, with its option to hand back the value it replaced (in one step,
    as Forge does), which Forge's types allow only with keyPolicy OVERRIDE, and keyPolicy FAIL_IF_EXISTS, which writes
    nothing over a key that exists and fails. */
export const setIn = (store) => async (key, value, options) => {
  if (options?.returnValue && options.keyPolicy !== 'OVERRIDE') throw new Error('Forge returns a value only with keyPolicy OVERRIDE');
  if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) throw new Error(`${key} exists`);
  const before = store.get(key);
  store.set(key, structuredClone(value));
  return options?.returnValue === 'PREVIOUS' && before !== undefined ? { key, value: before } : undefined;
};

// the attribute each index in manifest.yml sorts on
const INDEX_RANGES = { 'by-time': 'updatedAt' };
const MOST_PER_QUERY = 100; // what Forge's storage returns at most in one page
const MOST_PER_BATCH = 25; // the keys Forge's storage takes at most in one batch call

/** Forge's custom entity store over a Map, each row kept as `<entity>/<key>` (and a plain key as itself), failing as
    Forge does: a set with keyPolicy FAIL_IF_EXISTS on a row that exists, and a transaction any of whose conditions
    does not hold on the rows as stored, which then writes nothing. Each failure is noted in `failed`. An index query
    pages through the entity's rows by the attribute its index sorts on, between two values when asked (`where`); batch
    reads and writes take up to 25 keys. */
export function entityStore(store, failed = []) {
  const at = (entityName, key) => (entityName ? `${entityName}/${key}` : key);
  const fail = (why) => { failed.push(why); throw new Error(why); };
  // Forge's `integer` attribute is 32-bit, and every number an entity of this app keeps is declared `integer`
  const INT32 = 2 ** 31 - 1;
  const typed = (entityName, key, value) => {
    const wrong = entityName && Object.entries(value ?? {}).find(([, v]) => typeof v === 'number' && !(Number.isInteger(v) && Math.abs(v) <= INT32));
    if (wrong) fail(`${entityName}/${key}: INCORRECT_PROPERTY_TYPE (${wrong[0]} = ${wrong[1]} is not a 32-bit integer)`);
  };
  const holds = (row, { property, condition, values }) => {
    if (condition !== 'EQUAL_TO') throw new Error(`this fake knows EQUAL_TO only, not ${condition}`);
    return row !== undefined && row[property] === values[0];
  };
  const transact = () => {
    const sets = [];
    const builder = {
      set(key, value, { entityName, conditions } = {}) { sets.push({ key, value, entityName, conditions }); return builder; },
      async execute() {
        for (const { key, entityName, conditions } of sets) {
          if (conditions && !conditions.filters().every((c) => holds(store.get(at(entityName, key)), c))) {
            fail(`a condition on ${entityName}/${key} does not hold`);
          }
        }
        for (const { key, value, entityName } of sets) typed(entityName, key, value);
        for (const { key, value, entityName } of sets) store.set(at(entityName, key), structuredClone(value));
      },
    };
    return builder;
  };
  const query = (entityName) => {
    const asked = { range: null, sort: 'ASC', limit: 10, from: 0, within: null };
    const builder = {
      index(name) { asked.range = INDEX_RANGES[name] ?? fail(`no index ${name}`); return builder; },
      // the index's range attribute, between two values, both included; this fake knows BETWEEN only
      where({ condition, values }) {
        asked.within = condition === 'BETWEEN' ? values : fail(`this fake knows BETWEEN only, not ${condition}`);
        return builder;
      },
      sort(order) { asked.sort = order; return builder; },
      limit(n) { asked.limit = n > MOST_PER_QUERY ? fail(`a page of ${n} is more than Forge returns`) : n; return builder; },
      cursor(c) { asked.from = Number(c); return builder; },
      async getMany() {
        const own = `${entityName}/`;
        const inRange = (v) => !asked.within || (v[asked.range] >= asked.within[0] && v[asked.range] <= asked.within[1]);
        const rows = [...store].filter(([k, v]) => k.startsWith(own) && inRange(v)).map(([k, value]) => ({ key: k.slice(own.length), value }))
          .sort((a, b) => (a.value[asked.range] - b.value[asked.range]) * (asked.sort === 'DESC' ? -1 : 1));
        const end = asked.from + asked.limit;
        return { results: structuredClone(rows.slice(asked.from, end)), ...(end < rows.length ? { nextCursor: String(end) } : {}) };
      },
    };
    return builder;
  };
  const batch = (items) => (items.length > MOST_PER_BATCH ? fail(`a batch of ${items.length} keys is more than Forge takes`) : items);
  async function batchGet(items) {
    const found = batch(items).filter(({ key, entityName }) => store.has(at(entityName, key)));
    return { successfulKeys: found.map(({ key, entityName }) => ({ key, ...(entityName ? { entityName } : {}),
      value: structuredClone(store.get(at(entityName, key))) })), failedKeys: [] };
  }
  async function batchSet(items) {
    for (const { key, value, entityName } of batch(items)) typed(entityName, key, value);
    for (const { key, value, entityName } of batch(items)) store.set(at(entityName, key), structuredClone(value));
    return { successfulKeys: items.map(({ key, entityName }) => ({ key, entityName })), failedKeys: [] };
  }
  const entity = (entityName) => ({
    query: () => query(entityName),
    get: async (key) => structuredClone(store.get(at(entityName, key))),
    async set(key, value, options) {
      if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(at(entityName, key))) fail(`${entityName}/${key} exists`);
      typed(entityName, key, value);
      store.set(at(entityName, key), structuredClone(value));
    },
  });
  return { entity, transact, batchGet, batchSet };
}

/** Forge storage's key query over a Map: the keys that begin with the prefix asked for (with
    `WhereConditions: { beginsWith: (prefix) => ({ prefix }) }` in the mock), a page at a time, at most 100. */
export const queryIn = (store) => () => {
  const asked = { prefix: '', limit: 10, from: 0 };
  const query = {
    where(property, cond) {
      if (property !== 'key') throw new Error(`Forge's key query filters on the key only, not ${property}`);
      asked.prefix = cond.prefix;
      return query;
    },
    limit(n) { if (n > MOST_PER_QUERY) throw new Error(`a page of ${n} is more than Forge returns`); asked.limit = n; return query; },
    cursor(c) { asked.from = Number(c); return query; },
    async getMany() {
      const rows = [...store].filter(([k]) => k.startsWith(asked.prefix)).map(([key, value]) => ({ key, value }));
      const end = asked.from + asked.limit;
      return { results: rows.slice(asked.from, end), ...(end < rows.length ? { nextCursor: String(end) } : {}) };
    },
  };
  return query;
};
