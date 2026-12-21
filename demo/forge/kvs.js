// '@forge/kvs' in the browser demo: the tests' fake of Forge storage over one Map in the page, gone when it is closed.
import { WhereConditions as Forge } from './conditions.js';
import { entityStore, queryIn, setIn } from '../../test/forge-fakes.js';

export { Filter, FilterConditions, Sort } from './conditions.js';
export const WhereConditions = { ...Forge, beginsWith: (prefix) => ({ prefix }) }; // as queryIn reads it

export const stored = new Map();
const secrets = new Map();
const get = (store) => async (key) => structuredClone(store.get(key));
export const kvs = { get: get(stored), set: setIn(stored), delete: async (key) => { stored.delete(key); }, getSecret: get(secrets), setSecret: setIn(secrets),
  query: queryIn(stored), ...entityStore(stored) };
