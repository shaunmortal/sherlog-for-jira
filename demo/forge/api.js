// '@forge/api' in the browser demo: Jira and Confluence are the small stand-in in ../jira.js, and nothing is fetched.
import { requestConfluence, requestJira } from '../jira.js';

export { route } from '../../test/forge-fakes.js';

const as = (who) => ({
  requestJira: (path, options) => requestJira(who, path, options),
  requestConfluence: (path, options) => requestConfluence(path, options),
  requestTeamworkGraph: async () => ({ ok: false, status: 404 }),
});
export const fetch = async () => { throw new Error('the browser demo fetches nothing'); };
export default { asUser: () => as('You'), asApp: () => as('Sherlog') };
