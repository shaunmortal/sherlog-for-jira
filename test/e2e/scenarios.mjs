// What each resolver answers in each page and state the browser checks open: the rendered UI tests' fixtures
// (test/ui-fixtures.js), shaped as src/index.js returns them, and the journey's small fake of the server, whose state
// moves as Sherlog's does: a demo incident filed, its run read until its verdict, a rollback filed, the fix checked,
// the review written.
import { generateKeyPairSync } from 'node:crypto';
import { DONE, FAILED, FROM_MONITORING, HANDED, PANEL_OPENS, QUIET, RUNNING } from '../ui-fixtures.js';
import { fingerprintOf } from '../../src/record-chain.js';
import { gadgetOf, slim } from '../../src/dashboard.js';
import { DEMO_SUMMARY } from '../../src/demo.js';
import { DATADOG_QUERIES, DATADOG_VERSIONS, DEMO_URL } from '../../src/settings.js';

const at = Date.UTC(2026, 11, 4, 14, 2);
const MINUTE = 60_000;
const VERIFIED = { at, cleared: true, service: 'payment', method: 'monitoring', stillAbnormal: [] };
const SPACES = { spaces: [{ id: '98305', key: 'OPS', name: 'Operations' }, { id: '131073', key: 'personal', name: 'Your personal space' }] };
const SEEN = { service: 'payment', metric: 'error_rate', sameReading: false, more: 2, matches: [
  { issueKey: 'OPS-7', summary: 'Orders failing', at: Date.UTC(2026, 11, 1, 9, 30), service: 'payment', answered: true,
    metric: 'error_rate', sameReading: true, fixHeld: true, review: 'https://x.atlassian.net/wiki/spaces/OPS/pages/7' },
  { issueKey: 'OPS-5', summary: 'Checkout errors', at: Date.UTC(2026, 10, 24, 18, 0), service: 'payment', answered: true,
    metric: 'error_rate', sameReading: true, fixHeld: false, review: null },
] };
// the site's public key, made here at random for the harness: none is written in the repository
const PUBLIC_KEY = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
const FINGERPRINT = fingerprintOf(PUBLIC_KEY);
const RECORD = { ok: true, count: 4, head: 'c'.repeat(64), fingerprint: FINGERPRINT, words: `Record intact: 4 entries, signed by this site's key ${FINGERPRINT}.` };
const NOT_INTACT = { ok: false, count: 4, entry: 2, fingerprint: FINGERPRINT, why: 'its signature does not verify with this key: it was changed after it was signed',
  words: 'Record not intact: entry 2 of 4 fails: its signature does not verify with this key: it was changed after it was signed.' };
/** What a finished run's panel asks beside the run: the sign-off, earlier incidents, Teamwork Graph, the spaces and the
    incident's record. */
const AROUND = { 'signoff:get': { signoff: null }, seenBefore: { matches: [] }, graphDeploy: null, spaces: SPACES, 'record:check': RECORD,
  'record:export': { attached: 'sherlog-record-OPS-12-20261204T140200Z.json', words: RECORD.words } };
const SOURCE = { connected: true, demo: true, auto: true };

/** A verdict with how its outage spread, so the picture is drawn: red and amber, then green once the fix is verified. */
const SPREAD = { ...FROM_MONITORING, verdict: { ...FROM_MONITORING.verdict, spread: [{ service: 'checkout', via: 'payment', hops: 1 }, { service: 'frontend', via: 'checkout', hops: 2 }] } };

/** The issue panel's states, each as `get` and the rest answer it. */
export const PANEL = {
  'running': { ...PANEL_OPENS, get: RUNNING },
  'verdict very likely, fix verified': { ...PANEL_OPENS, ...AROUND, seenBefore: SEEN,
    get: { ...SPREAD, rollbackKey: 'OPS-42', fixCheck: VERIFIED },
    history: [{ ...slim('run:OPS-12', { ...DONE, feedback: { right: true, cause: null } }), updatedAt: at - 60 * MINUTE }] },
  'verdict with how the outage spread': { ...PANEL_OPENS, ...AROUND, get: SPREAD },
  'handed to a person': { ...PANEL_OPENS, ...AROUND, get: HANDED },
  'nothing stands out': { ...PANEL_OPENS, ...AROUND, get: QUIET },
  'outside the measured record': { ...PANEL_OPENS, ...AROUND, get: { ...FROM_MONITORING, quietLastMinute: true } },
  'record not intact': { ...PANEL_OPENS, ...AROUND, 'record:check': NOT_INTACT, get: { ...FROM_MONITORING, rollbackKey: 'OPS-42', fixCheck: VERIFIED } },
  'failed': { ...PANEL_OPENS, get: FAILED, 'source:status': SOURCE },
  'not investigated, monitoring connected': { ...PANEL_OPENS, 'source:status': SOURCE,
    attachments: [{ id: '10001', filename: 'checkout-outage.json' }] },
  'on a real incident': { ...PANEL_OPENS, realIncident: { real: true } },
};

/** The side glance's states. */
export const GLANCE = {
  'glance, root cause': { get: DONE, 'gate:glance': { on: true, project: 'INC' }, 'signoff:get': { signoff: null, separate: false } },
  'glance, handed to a person': { get: HANDED, 'gate:glance': null },
  'glance, outside the measured record': { get: { ...FROM_MONITORING, quietLastMinute: true }, 'gate:glance': { on: true, project: 'INC' },
    'signoff:get': { signoff: null, separate: false } },
};

const SITE = [
  { ...slim('run:OPS-12', { ...FROM_MONITORING, rollbackKey: 'OPS-42', updatedAt: at, fixCheck: VERIFIED,
    pirUrl: 'https://acme.atlassian.net/wiki/spaces/OPS/pages/98411' }), summary: 'Checkout failing for some shoppers', created: at - 6 * MINUTE },
  { ...slim('run:OPS-9', { ...DONE, feedback: { right: true, cause: null, at }, updatedAt: at - MINUTE }), summary: 'Trying Sherlog on the sample',
    created: at - 2 * 24 * 60 * MINUTE },
  { ...slim('run:OPS-14', { ...HANDED, updatedAt: at - 2 * MINUTE }), summary: 'Search is slow', created: at - 9 * MINUTE },
  { ...slim('run:OPS-15', RUNNING), summary: 'Cart errors', created: at },
];
const PROJECTS = { projects: [{ label: 'Operations (OPS)', value: 'OPS' }, { label: 'Web (WEB)', value: 'WEB' }] };

/** The dashboard's states. */
export const DASHBOARD = {
  'dashboard': { dashboard: { runs: SITE }, 'demo:projects': PROJECTS },
  'dashboard, no investigations yet': { dashboard: { runs: [] }, 'demo:projects': PROJECTS },
};

/** A dashboard gadget's context: its configuration, the project picked in its edit view. */
const GADGET_OF = (project) => ({ extension: { type: 'jira:dashboardGadget', gadgetConfiguration: { project } } });
const WAITING = { ...slim('run:OPS-17', { ...FROM_MONITORING, updatedAt: at - 3 * MINUTE }), summary: 'Payments failing', created: at - 9 * MINUTE, open: true };
const RESOLVED = { ...slim('run:OPS-11', { ...FROM_MONITORING, updatedAt: at - 9 * MINUTE }), summary: 'Search errors', created: at - 20 * MINUTE, open: false };

/** The dashboard gadget's states, and its edit view's: the four figures and the incidents waiting on a fix check, a
    project with none finished, and the project picker. */
export const GADGET = {
  'gadget': { 'view:getContext': GADGET_OF('OPS'), gadget: { project: 'OPS', ...gadgetOf([SITE[0], WAITING, SITE[1], RESOLVED, SITE[2], SITE[3]]) } },
  'gadget, nothing finished yet': { 'view:getContext': GADGET_OF('WEB'), gadget: { project: 'WEB', ...gadgetOf([]) } },
};
export const GADGET_EDIT = {
  'gadget, edit': { 'view:getContext': GADGET_OF('OPS'), 'gadget:projects': PROJECTS, 'view:submit': true },
};

const GATE = { projectKey: 'INC', projectId: '10000', issueTypes: ['10001'], ari: 'ari:cloud:ecosystem::extension/a/e/static/sherlog-fix-gate', at: 1,
  workflows: [{ id: 'wf-inc', name: 'Incident workflow', transitions: [{ id: '21', name: 'Resolve' }, { id: '31', name: 'Close' }] }] };
const INTAKE_URL = 'https://8f2c1a9e-0000-4000-8000-000000000001.hello.atlassian-dev.net/x1/sherlog-intake-a1b2c3';
const SETTINGS = { url: '', config: null, auto: true, demo: false, nothingStandsOut: false, hasToken: false, gateFailsClosed: false,
  gateSeparateDuties: false, gate: GATE, gateSeen: { issueKey: 'INC-8', at: Date.now() - 2 * 60 * MINUTE, result: false } };
const SETTINGS_OPENS = { 'gate:projects': { projects: [{ label: 'Incidents (INC), company-managed', value: 'INC' }] },
  'intake:get': { url: INTAKE_URL, projectKey: 'OPS', secretAt: Date.parse('2026-12-05T09:30:00Z') },
  // the secret Make or Rotate shows once: a made-up value
  'intake:secret': { secret: 'example-secret-for-the-harness-only', secretAt: Date.parse('2026-12-05T10:00:00Z') },
  'guard:get': { url: INTAKE_URL.replace('sherlog-intake', 'sherlog-deploy-guard'), secretAt: Date.parse('2026-12-05T11:15:00Z'), failsClosed: false },
  'guard:secret': { secret: 'another-example-secret-for-the-harness', secretAt: Date.parse('2026-12-05T11:30:00Z') },
  'guard:mode': { failsClosed: true },
  'record:key': { publicKey: PUBLIC_KEY, fingerprint: FINGERPRINT } };

/** The settings page's states: a store to connect, with the resolve gate on and the alert intake and the deploy
    guard set up; the demo store; the Forge-only edition, whose way in is the alert intake; and Datadog as the source. */
export const SETTINGS_PAGE = {
  'settings, a store to connect': { ...SETTINGS_OPENS, 'settings:get': SETTINGS },
  'settings, the demo store': { ...SETTINGS_OPENS, 'settings:get': { ...SETTINGS, url: DEMO_URL, demo: true, gate: null, gateSeen: null } },
  'settings, Forge-only edition': { ...SETTINGS_OPENS, 'settings:get': { ...SETTINGS, noEgress: true, gate: null, gateSeen: null } },
  // Datadog as the source, saved: its site, its two keys said to be kept, its tag and queries, the call graph typed
  'settings, Datadog': { ...SETTINGS_OPENS, 'settings:get': { ...SETTINGS, url: 'https://api.datadoghq.eu', gate: null, gateSeen: null,
    source: 'datadog', hasDatadogApiKey: true, hasDatadogAppKey: true, datadog: { site: 'datadoghq.eu', tag: 'service',
      queries: DATADOG_QUERIES, versions: DATADOG_VERSIONS, calls: { frontend: ['cart'], cart: [] } } } },
};

/** The journey's server: a demo incident filed from the dashboard, investigated from the demo store (its run read as
    in progress first, then as finished), then the loop under its verdict. Each answer changes what `get` reads after. */
export function journey() {
  const issue = 'OPS-43';
  let run = null;
  let reads = 0;
  const finished = () => ({ ...FROM_MONITORING, demo: true, requestId: `${Date.now()}-demo43`, updatedAt: Date.now() });
  return {
    issue,
    answers: {
      dashboard: { runs: [] },
      'demo:projects': PROJECTS,
      'demo:create': ({ project }) => {
        if (project !== 'OPS') throw new Error(`a demo incident in ${project}, not OPS`);
        run = { ...RUNNING, kind: 'monitoring', demo: true, by: 'automation', updatedAt: Date.now() };
        return { key: issue, summary: DEMO_SUMMARY };
      },
      // the first read finds the run in progress; the queue consumer has saved its verdict by the next
      get: () => {
        reads += 1;
        if (run?.phase === 'investigating' && reads > 1) run = finished();
        return run;
      },
      history: [], attachments: [], 'source:status': SOURCE, realIncident: { real: false },
      'signoff:get': { signoff: null }, seenBefore: { matches: [] }, spaces: SPACES, 'record:check': RECORD,
      rollback: () => {
        run = { ...run, rollbackKey: 'OPS-44' };
        return { key: 'OPS-44', type: 'Change' };
      },
      verifyFix: () => {
        run = { ...run, fixCheck: { ...VERIFIED, at: Date.now(), method: 'replay' } };
        return { fixCheck: run.fixCheck, reading: run.reading };
      },
      pir: ({ spaceId }) => {
        if (spaceId !== '98305') throw new Error(`the review in space ${spaceId}, not Operations`);
        run = { ...run, pirUrl: 'https://acme.atlassian.net/wiki/spaces/OPS/pages/98411' };
        return { url: run.pirUrl };
      },
    },
  };
}
