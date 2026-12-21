// Sherlog's server side in the browser demo: the Forge-only edition's own entry (src/forge-only.js) and everything it
// loads, with Forge's modules swapped for the stand-ins in forge/ (build.mjs). The page calls it as Jira calls the app.
import { handler, onIssueUpdated, runJob, whyNotService } from '../src/forge-only.js';
import { answerWith, blaming } from './claude.js';
import { consumeWith } from './forge/events.js';
import { stored } from './forge/kvs.js';
import { complete, site } from './jira.js';
import { pick, roots } from './outages.js';

consumeWith(runJob);

const CLOUD_ID = '00000000-0000-4000-8000-000000000000';
const contextOf = (issueKey) => ({ cloudId: CLOUD_ID, extension: { ...(issueKey ? { issue: { key: issueKey } } : {}), project: { key: 'OPS' } } });

/** A page of the app calls a resolver, on `issueKey` for the panel. */
export const invoke = (functionKey, payload, issueKey) => handler({ call: { functionKey, payload: payload ?? undefined }, context: contextOf(issueKey) }, {});
/** The team finished the rollback: the work item is moved to done, and Jira tells the app. */
export const finish = (key) => onIssueUpdated(complete(key));
export const whyNot = (issueKey, service) => whyNotService({ issueKey, service });
/** Change one entry of the incident's record in storage, as someone with access to it could. */
export function tamper(issueKey, seq) {
  const key = `record:${issueKey}:${seq}`;
  const entry = stored.get(key);
  stored.set(key, { ...entry, data: { ...entry.data, answer: 'email', by: 'nobody' } });
}
export { answerWith, blaming, pick, roots, site };
