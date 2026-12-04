// The recorded runs behind the README's 92.5%, replayed through this app's own engine at no cost: 60 of the 252 real
// outages every time (their telemetry is committed in eval/fixtures), all 252 when SHERLOG_RE2_DIR points at the
// converted documents. Each must give the alarm, the answer or hand-over and the blast radius that were recorded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { replay } from '../eval/replay.mjs';
import { load } from '../eval/score.mjs';

const records = load('re2-sherlog.jsonl');
const fixture = JSON.parse(gunzipSync(readFileSync(new URL('../eval/fixtures/re2-docs-60.json.gz', import.meta.url))).toString());
const full = process.env.SHERLOG_RE2_DIR;
const docOf = (id) => fixture[id] ?? (full && existsSync(`${full}/${id}.json`) ? JSON.parse(readFileSync(`${full}/${id}.json`, 'utf8')) : null);

/** The verifier became stricter after these runs: a get_dependencies call now vouches only for the service it was
    asked about. A suspect it alone supported was verified then and is not now; nothing else may differ. */
function stricterOnly(record, now, recorded) {
  return recorded.verified.every((was, i) => was === now.verified[i]
    || (was && !now.verified[i] && record.causes[i].evidence.every((id) => {
      const call = record.tools.slice(record.tools.map((t) => t.id).lastIndexOf('c0')).find((t) => t.id === id);
      return call?.name === 'get_dependencies' ? call.args.service !== record.causes[i].service : !call?.shows.includes(record.causes[i].service);
    })));
}

test('recorded real-outage runs replay through this engine to the same alarm, answer, hand-over and blast radius', async () => {
  const cases = records.filter((r) => docOf(r.case_id));
  assert.ok(cases.length >= 60, `only ${cases.length} documents found`);
  for (const record of cases) {
    const { now, recorded } = await replay(record, docOf(record.case_id));
    const where = record.case_id;
    assert.equal(now.alarm, recorded.alarm, `${where}: alarm`);
    assert.equal(now.answer, recorded.answer, `${where}: answer`);
    assert.equal(now.escalation, recorded.escalation, `${where}: hand-over`);
    assert.deepEqual(now.blast, recorded.blast, `${where}: blast radius`);
    assert.equal(now.calls, recorded.calls, `${where}: tool calls`);
    assert.ok(stricterOnly(record, now, recorded), `${where}: verified ${now.verified} vs recorded ${recorded.verified}`);
  }
});
