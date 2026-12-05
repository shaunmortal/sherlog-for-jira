// The Forge-only edition's entry: editions/forge-only/manifest.yml names its functions here (`handler: forge-only.NAME`).
// They are src/index.js's, less the Rovo drill action, with the no-egress switch on (src/edition.js). Named one by one,
// as Forge's handler check reads them; test/edition.test.js checks them against that manifest.
import { turnOffEgress } from './edition.js';

turnOffEgress();

export { deployGuard, fixGate, getVerdict, handler, intake, monitoringAction, onAttachmentEvent, onIssueCreated, onIssueUpdated, reviewAction,
  runJob, sampleAction, sweep, whyNotService } from './index.js';
