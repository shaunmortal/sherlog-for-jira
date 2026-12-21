// The post-incident review in Confluence (optional: the app must also be installed in Confluence), written from the
// panel or by Rovo.
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { toPirAdf } from './report.js';
import { asSpaces } from './confluence.js';
import { seenBefore } from './seen-before.js';
import { json, oneAtATime, patchRun, readRun } from './shared.js';
import { checkedRecord } from './record.js';

const NOT_IN_CONFLUENCE = 'Install Sherlog in Confluence on this site, and the review can be written there.';

// the Confluence space this site's last review went to, offered first in the picker next time
const LAST_SPACE_KEY = 'review:space';
const SPACES_PAGE = 250; // the most spaces Confluence answers in one page
// ponytail: a site with more spaces than this lists the first of them; a search box if a site outgrows it
const MAX_SPACES = 500;

/** The Confluence spaces the person can see (up to MAX_SPACES, a page at a time), with the id of the space this site's
    last review went to (null before the first), or an error to show them. */
export async function listSpaces() {
  try {
    const found = [];
    let cursor;
    do {
      const res = await api.asUser().requestConfluence(cursor
        ? route`/wiki/api/v2/spaces?limit=${SPACES_PAGE}&status=current&cursor=${cursor}`
        : route`/wiki/api/v2/spaces?limit=${SPACES_PAGE}&status=current`, { headers: json });
      if (!res.ok) return { error: [401, 403, 404].includes(res.status) ? NOT_IN_CONFLUENCE : `Confluence answered ${res.status}.` };
      const body = await res.json();
      found.push(...(body.results || []));
      // the next page's cursor, from the link Confluence gives to it
      const next = body._links?.next;
      cursor = next && new URLSearchParams(next.split('?')[1]).get('cursor');
    } while (cursor && found.length < MAX_SPACES); // whole pages of SPACES_PAGE, so at most MAX_SPACES
    return { spaces: asSpaces(found), last: (await kvs.get(LAST_SPACE_KEY)) ?? null };
  } catch (err) {
    console.error('sherlog spaces failed', err);
    return { error: NOT_IN_CONFLUENCE };
  }
}

/** Write the post-incident review into a space, as the person, and link it from the issue; once per run. */
export async function writeReview(issueKey, spaceId) {
  const run = await readRun(issueKey);
  if (!run || run.phase !== 'done') return { error: 'Let Sherlog finish an investigation on this issue first.' };
  if (run.pirUrl) return { url: run.pirUrl };
  if (!/^\d+$/.test(String(spaceId || ''))) return { error: 'Pick a Confluence space.' };
  const written = async () => {
    const url = (await readRun(issueKey))?.pirUrl;
    return url ? { url } : null;
  };
  return oneAtATime(`review-writing:${issueKey}`, run.requestId, written, () => writePage(issueKey, spaceId, run),
    'The review of this incident is being written right now. Open the incident again in a moment to see it.');
}

async function writePage(issueKey, spaceId, run) {
  try {
    const found = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?fields=summary`, { headers: json });
    const issue = { key: issueKey, summary: ((found.ok && (await found.json())?.fields?.summary) || '').trim() };
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    const seen = await seenBefore(issueKey, run); // earlier incidents with the same root cause, as the writer sees them
    // the incident's signed record, checked as the review is written; one that cannot be read leaves the review without it
    const record = await checkedRecord(issueKey).catch((err) => {
      console.error('sherlog record not read for the review', issueKey, err);
      return null;
    });
    const page = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
      method: 'POST', headers: json,
      body: JSON.stringify({
        spaceId: String(spaceId), status: 'current',
        title: `Post-incident review: ${issueKey} ${issue.summary} (${stamp} UTC)`.slice(0, 255),
        body: { representation: 'atlas_doc_format', value: JSON.stringify(toPirAdf(run, issue, seen, record)) },
      }),
    });
    if (!page.ok) return { error: `Confluence refused the page (${page.status}).` };
    const made = await page.json();
    const url = `${made._links.base}${made._links.webui}`;
    // the review, linked from the incident; a link that fails leaves the page in place
    const linked = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/remotelink`, {
      method: 'POST', headers: json,
      body: JSON.stringify({ globalId: `sherlog-pir=${made.id}`, object: { url, title: `Post-incident review: ${issueKey}` } }),
    });
    if (!linked.ok) console.error('sherlog pir link failed', linked.status);
    await patchRun(issueKey, run.requestId, { pirUrl: url });
    await kvs.set(LAST_SPACE_KEY, String(spaceId));
    return { url };
  } catch (err) {
    console.error('sherlog pir failed', err);
    return { error: NOT_IN_CONFLUENCE };
  }
}
