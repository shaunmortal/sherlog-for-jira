// The settings page's resolvers, a Jira admin's alone: the monitoring store (and its optional Loki) kept, tested (with
// which kinds of change it holds for the deploy to roll back) and read for its call graph, the opt-ins, the resolve gate Sherlog added (src/gate-setup.js) and when it was last seen
// working; and 'source:status', which tells the panel whether a store is connected.
import { kvs } from '@forge/kvs';
import { checkStore, storeGraph } from './run.js';
import { graphMissing } from './callgraph.js';
import { storeLabels } from './labels.js';
import { checkLogs } from './loki.js';
import { changeSources } from './deploys.js';
import { DEMO_URL, SettingsError, cleanSettings } from './settings.js';
import { NO_STORE, noEgress } from './edition.js';
import { gateMode } from './gate.js';
import { GATE_KEY } from './gate-setup.js';
import { GATE_SEEN_KEY, LOKI_TOKEN_KEY, SOURCE_KEY, TOKEN_KEY, isAdmin, lokiGet, storeGet } from './shared.js';

/** Settings as kept (src/settings.js cleanSettings); in the Forge-only edition, the bundled demo store's alone, and
    no Loki. */
function settingsOf(payload) {
  if (noEgress() && String(payload?.url ?? '').trim().replace(/\/+$/, '') !== DEMO_URL) throw new SettingsError('url', NO_STORE);
  if (noEgress() && String(payload?.lokiUrl ?? '').trim()) throw new SettingsError('lokiUrl', NO_STORE);
  return cleanSettings(payload);
}

export function defineSettings(resolver) {
  resolver.define('settings:get', async () => {
    if (!(await isAdmin())) return { error: 'Only a Jira admin can see these settings.' };
    const kept = (await kvs.get(SOURCE_KEY)) || {};
    const { failsClosed, separate } = gateMode(kept);
    return { url: kept.url || '', config: kept.config || null, auto: kept.auto !== false, demo: !!kept.demo,
      nothingStandsOut: kept.nothingStandsOut === true, hasToken: !kept.demo && !!(await kvs.getSecret(TOKEN_KEY)),
      lokiUrl: kept.loki?.url ?? '', lokiQuery: kept.loki?.query ?? '', hasLokiToken: !!kept.loki && !!(await kvs.getSecret(LOKI_TOKEN_KEY)),
      gateFailsClosed: failsClosed, gateSeparateDuties: separate, gateSeen: (await kvs.get(GATE_SEEN_KEY)) ?? null,
      gate: (await kvs.get(GATE_KEY)) ?? null,
      ...(noEgress() ? { noEgress: true } : {}) };
  });
  resolver.define('settings:save', async ({ payload }) => {
    if (!(await isAdmin())) return { error: 'Only a Jira admin can change these settings.' };
    try {
      const settings = settingsOf(payload);
      await kvs.set(SOURCE_KEY, settings);
      if (settings.demo || payload?.clearToken) await kvs.deleteSecret(TOKEN_KEY);
      else if (payload?.token) await kvs.setSecret(TOKEN_KEY, String(payload.token));
      // a Loki taken out takes its token with it
      if (!settings.loki || payload?.clearLokiToken) await kvs.deleteSecret(LOKI_TOKEN_KEY);
      else if (payload?.lokiToken) await kvs.setSecret(LOKI_TOKEN_KEY, String(payload.lokiToken));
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
      const found = /** @type {{ error?: string, services?: string[] }} */ (await checkStore(settings, now, get).catch((err) => ({ error: err.message })));
      if (!found.services) return { ...found, labels };
      // which kinds of change the store holds, for the deploy a run names (src/deploys.js): each found or not
      const changes = await changeSources(settings.url, now, get);
      if (!settings.loki) return { ...found, labels, changes };
      // the logs of the first few services found, with Loki's own token: whether a run will read them
      const getLogs = lokiGet(payload?.lokiToken || (await kvs.getSecret(LOKI_TOKEN_KEY)));
      return { ...found, labels, changes, logs: await checkLogs(settings.loki, found.services, now, getLogs, settings.config.rename) };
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
