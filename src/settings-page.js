// The settings page's resolvers, a Jira admin's alone: the monitoring store (and its optional Loki), or Datadog, kept,
// tested (with which kinds of change a store holds for the deploy to roll back) and read for its call graph, the
// opt-ins, the resolve gate Sherlog added (src/gate-setup.js) and when it was last seen
// working; and 'source:status', which tells the panel whether a store is connected.
import { kvs } from '@forge/kvs';
import { checkDatadog, checkStore, storeGraph } from './run.js';
import { graphMissing } from './callgraph.js';
import { storeLabels } from './labels.js';
import { checkLogs } from './loki.js';
import { changeSources } from './deploys.js';
import { DATADOG_KEY_WORDS, DEMO_URL, SettingsError, cleanSettings } from './settings.js';
import { NO_STORE, noEgress } from './edition.js';
import { gateMode } from './gate.js';
import { GATE_KEY } from './gate-setup.js';
import { DATADOG_KEY_NAMES, GATE_SEEN_KEY, LOKI_TOKEN_KEY, SOURCE_KEY, TOKEN_KEY, datadogGet, datadogKeys, isAdmin, lokiGet,
  storeGet } from './shared.js';

/** Settings as kept (src/settings.js cleanSettings); in the Forge-only edition, the bundled demo store's alone, and
    no Loki or Datadog. */
function settingsOf(payload) {
  const demo = payload?.source !== 'datadog' && String(payload?.url).trim().replace(/\/+$/, '') === DEMO_URL;
  if (noEgress() && !demo) throw new SettingsError('url', NO_STORE);
  if (noEgress() && String(payload?.lokiUrl ?? '').trim()) throw new SettingsError('lokiUrl', NO_STORE);
  return cleanSettings(payload);
}

const TYPED = { api: 'datadogApiKey', app: 'datadogAppKey' }; // each of Datadog's keys as the page sends it

/** Datadog's two keys: each as typed on the page, else as kept. Throws a SettingsError for one neither typed nor kept. */
async function keysOf(payload) {
  const kept = await datadogKeys();
  const keys = { api: payload[TYPED.api] || kept.api, app: payload[TYPED.app] || kept.app };
  const missing = TYPED[Object.keys(TYPED).find((which) => !keys[which])];
  if (missing) throw new SettingsError(missing, DATADOG_KEY_WORDS[missing]);
  return keys;
}

const sameHost = (a, b) => !!a && !!b && URL.canParse(a) && URL.canParse(b) && new URL(a).origin === new URL(b).origin;

/** The token kept under `name`, for the store at `url`: only when `keptUrl`, the address it was saved for, is on the
    same host. A token typed for one host is never sent to another: a store that moved needs its token typed again. */
const keptToken = async (name, url, keptUrl) => (sameHost(url, keptUrl) ? kvs.getSecret(name) : null);

/** Datadog's settings for the page: never a key, only whether each is kept. */
async function datadogOf(kept) {
  if (!kept.datadog) return {};
  const keys = await datadogKeys();
  return { source: 'datadog', datadog: kept.datadog, hasDatadogApiKey: !!keys.api, hasDatadogAppKey: !!keys.app };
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
      gate: (await kvs.get(GATE_KEY)) ?? null, ...(await datadogOf(kept)),
      ...(noEgress() ? { noEgress: true } : {}) };
  });
  resolver.define('settings:save', async ({ payload }) => {
    if (!(await isAdmin())) return { error: 'Only a Jira admin can change these settings.' };
    try {
      const settings = settingsOf(payload);
      const keys = settings.datadog ? await keysOf(payload) : null; // refused before anything is kept
      const before = await kvs.get(SOURCE_KEY);
      await kvs.set(SOURCE_KEY, settings);
      // a store saved on another host with no token typed keeps none: the one kept was the other host's
      if (settings.demo || settings.datadog || payload?.clearToken || (!payload?.token && !sameHost(settings.url, before?.url))) await kvs.deleteSecret(TOKEN_KEY);
      else if (payload?.token) await kvs.setSecret(TOKEN_KEY, String(payload.token));
      // Datadog's keys are kept while it is the source (each as typed, else as it was), and go with it
      for (const [which, name] of Object.entries(DATADOG_KEY_NAMES)) await (keys ? kvs.setSecret(name, String(keys[which])) : kvs.deleteSecret(name));
      // a Loki taken out takes its token with it
      if (!settings.loki || payload?.clearLokiToken || (!payload?.lokiToken && !sameHost(settings.loki.url, before?.loki?.url))) await kvs.deleteSecret(LOKI_TOKEN_KEY);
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
      // Datadog: the services each of its four queries found, and whether an alarm is firing, from its own API
      if (settings.datadog) return await checkDatadog(settings, Date.now() / 1000, datadogGet(await keysOf(payload)));
      const kept = await kvs.get(SOURCE_KEY);
      const token = settings.demo ? null : (payload?.token || (await keptToken(TOKEN_KEY, settings.url, kept?.url)));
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
      const getLogs = lokiGet(payload?.lokiToken || (await keptToken(LOKI_TOKEN_KEY, settings.loki.url, kept?.loki?.url)));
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
      if (settings.datadog) return { why: 'Sherlog does not read a call graph from Datadog: type which service calls which in its settings.' };
      const token = payload?.token || (await keptToken(TOKEN_KEY, settings.url, (await kvs.get(SOURCE_KEY))?.url));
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
