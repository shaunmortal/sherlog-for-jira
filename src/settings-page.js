// The settings page's resolvers, a Jira admin's alone: the monitoring store kept, tested and read for its call graph,
// the opt-ins, and when the resolve gate was last seen working; and 'source:status', which tells the panel whether a
// store is connected.
import { kvs } from '@forge/kvs';
import { checkStore, storeGraph } from './run.js';
import { graphMissing } from './callgraph.js';
import { storeLabels } from './labels.js';
import { DEMO_URL, SettingsError, cleanSettings } from './settings.js';
import { NO_STORE, noEgress } from './edition.js';
import { gateMode } from './gate.js';
import { GATE_SEEN_KEY, SOURCE_KEY, TOKEN_KEY, isAdmin, storeGet } from './shared.js';

/** Settings as kept (src/settings.js cleanSettings); in the Forge-only edition, the bundled demo store's alone. */
function settingsOf(payload) {
  if (noEgress() && String(payload?.url ?? '').trim().replace(/\/+$/, '') !== DEMO_URL) throw new SettingsError('url', NO_STORE);
  return cleanSettings(payload);
}

export function defineSettings(resolver) {
  resolver.define('settings:get', async () => {
    if (!(await isAdmin())) return { error: 'Only a Jira admin can see these settings.' };
    const kept = (await kvs.get(SOURCE_KEY)) || {};
    const { failsClosed, separate } = gateMode(kept);
    return { url: kept.url || '', config: kept.config || null, auto: kept.auto !== false, demo: !!kept.demo,
      nothingStandsOut: kept.nothingStandsOut === true, hasToken: !kept.demo && !!(await kvs.getSecret(TOKEN_KEY)),
      gateFailsClosed: failsClosed, gateSeparateDuties: separate, gateSeen: (await kvs.get(GATE_SEEN_KEY)) ?? null,
      ...(noEgress() ? { noEgress: true } : {}) };
  });
  resolver.define('settings:save', async ({ payload }) => {
    if (!(await isAdmin())) return { error: 'Only a Jira admin can change these settings.' };
    try {
      const settings = settingsOf(payload);
      await kvs.set(SOURCE_KEY, settings);
      if (settings.demo || payload?.clearToken) await kvs.deleteSecret(TOKEN_KEY);
      else if (payload?.token) await kvs.setSecret(TOKEN_KEY, String(payload.token));
      return { saved: true, demo: settings.demo };
    } catch (err) {
      return { error: err.message };
    }
  });
  resolver.define('settings:test', async ({ payload }) => {
    if (!(await isAdmin())) return { error: 'Only a Jira admin can test the store.' };
    try {
      const settings = settingsOf(payload);
      const token = settings.demo ? null : (payload?.token || (await kvs.getSecret(TOKEN_KEY)));
      const [get, now] = [storeGet(token), Date.now() / 1000];
      if (settings.demo) return await checkStore(settings, now, get);
      // the labels on the series the queries read, for the page's service-label picker, also when the queries fail
      const labels = await storeLabels(settings.url, settings.config.queries, now, get);
      return { ...(await checkStore(settings, now, get).catch((err) => ({ error: err.message }))), labels };
    } catch (err) {
      return { error: err.message };
    }
  });
  // "Find who calls whom" on the settings page: the call graph the store's own service-graph metrics hold, put into
  // the config for the admin to read; nothing is kept until they save
  resolver.define('settings:graph', async ({ payload }) => {
    if (!(await isAdmin())) return { error: 'Only a Jira admin can read the store.' };
    try {
      const settings = settingsOf(payload);
      if (settings.demo) return { why: "Sherlog's demo store needs no call graph in settings: each run finds it in the store." };
      const token = payload?.token || (await kvs.getSecret(TOKEN_KEY));
      const { services, found } = await storeGraph(settings, Date.now() / 1000, storeGet(token));
      if (!found?.calls) return { why: graphMissing(found, services) };
      return { config: { ...settings.config, calls: found.calls }, edges: found.edges, services: found.services, metric: found.metric };
    } catch (err) {
      return { error: err.message };
    }
  });
  resolver.define('source:status', async () => {
    const kept = await kvs.get(SOURCE_KEY);
    return { connected: !!kept?.url, demo: !!kept?.demo, auto: kept?.auto !== false, ...(noEgress() ? { noEgress: true } : {}) };
  });
}
