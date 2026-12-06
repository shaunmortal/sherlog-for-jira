// Sherlog for Jira's entry: every function manifest.yml names (`handler: index.NAME`) is exported here. The panel and
// the pages call one resolver; Rovo, Jira's events, the queue, the workflow validator, the alert intake's and the
// deploy guard's web triggers and the hourly sweep each call a function of their own. Long work never runs in a
// resolver (25 s): it is queued (src/start.js), and the consumer (up to 900 s) drives it (src/consumer.js).
import Resolver from '@forge/resolver';
import { definePanel } from './panel.js';
import { defineDemo } from './demo-incident.js';
import { defineDashboard } from './dashboard-page.js';
import { defineSettings } from './settings-page.js';
import { defineSignoff } from './resolve-gate.js';
import { defineGateSetup } from './gate-setup.js';
import { defineIntake } from './intake.js';
import { defineDeployGuard } from './deploy-guard.js';
import { defineRecord } from './record.js';

const resolver = new Resolver();
for (const define of [definePanel, defineDemo, defineDashboard, defineSettings, defineSignoff, defineGateSetup, defineIntake, defineDeployGuard,
  defineRecord]) define(resolver);

export const handler = resolver.getDefinitions();
export { runJob } from './consumer.js';
export { onAttachmentEvent, onIssueCreated, onIssueUpdated } from './triggers.js';
export { getVerdict, monitoringAction, reviewAction, sampleAction, startDrillAction, whyNotService } from './rovo.js';
export { fixGate } from './resolve-gate.js';
export { sweep } from './sweep.js';
export { intake } from './intake.js';
export { deployGuard } from './deploy-guard.js';
