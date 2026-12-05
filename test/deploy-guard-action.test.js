// The GitHub Actions step that asks Sherlog's deploy guard before a deploy (.github/actions/sherlog-deploy-guard): its
// script run as a runner runs it, with bash and curl, against a server on this machine that answers as the web
// trigger's static outputs do. It passes on 200, fails on 409 with Sherlog's words, fails on any other answer, and
// never shows the secret.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

const ACTION = new URL('../.github/actions/sherlog-deploy-guard/', import.meta.url);
const SCRIPT = fileURLToPath(new URL('guard.sh', ACTION));
const SECRET = 'a-made-up-secret-for-the-deploy-guard-tests'; // never a real one
const HELD = 'Held: an open incident names this service as its root cause and Sherlog has not verified its fix. See the Sherlog panel in Jira.';

/** A server answering every request with `status` and `words`, keeping what it was sent; its URL. */
async function serve(status, words) {
  const got = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      got.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.writeHead(status, { 'content-type': 'text/plain' }).end(words);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/x1/sherlog-deploy-guard`, got, close: () => new Promise((r) => server.close(r)) };
}

/** Run the script as the action does, its inputs in the environment; its exit code and everything it printed. */
const run = (env) => new Promise((resolve) => {
  execFile('bash', [SCRIPT], { env: { PATH: process.env.PATH, SHERLOG_GUARD_SECRET: SECRET, SHERLOG_SERVICE: 'checkout', ...env } },
    (err, stdout, stderr) => resolve({ code: err ? err.code : 0, out: stdout + stderr }));
});

test('the step passes on 200 and fails on 409 with Sherlog\'s words, sending the secret only in its Authorization header', async () => {
  const clear = await serve(200, "Clear: no open incident is waiting on Sherlog's fix check of this service.");
  const passed = await run({ SHERLOG_GUARD_URL: clear.url, SHERLOG_COMMIT: '3f2a9c1d0e' });
  await clear.close();
  assert.equal(passed.code, 0, passed.out);
  assert.match(passed.out, /^Sherlog: Clear: no open incident is waiting on Sherlog's fix check of this service\.$/m);
  const [sent] = clear.got;
  assert.equal(sent.method, 'POST');
  assert.equal(sent.url, '/x1/sherlog-deploy-guard');
  assert.equal(sent.headers.authorization, `Bearer ${SECRET}`);
  assert.equal(sent.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(sent.body), { service: 'checkout', commit: '3f2a9c1d0e' });

  const held = await serve(409, HELD);
  const failed = await run({ SHERLOG_GUARD_URL: held.url, SHERLOG_COMMIT: '' });
  await held.close();
  assert.equal(failed.code, 1);
  assert.match(failed.out, new RegExp(`^::error title=Held by Sherlog::${HELD.replace(/[.]/g, '\\.')}$`, 'm'));
  assert.deepEqual(JSON.parse(held.got[0].body), { service: 'checkout' }, 'no commit given, none sent');
  for (const { out } of [passed, failed]) assert.ok(!out.includes(SECRET), 'the secret is never printed');
});

test('any other answer, or none, fails the step with what came back; a service or commit the guard would refuse fails before anything is sent', async () => {
  const refused = await serve(401, 'Refused.');
  const unauthorized = await run({ SHERLOG_GUARD_URL: refused.url });
  assert.equal(unauthorized.code, 1);
  assert.match(unauthorized.out, /^::error title=Sherlog's deploy guard answered 401::Refused\.$/m);
  const wrong = [{ SHERLOG_SERVICE: 'check_out' }, { SHERLOG_SERVICE: 'checkout"}, "x": "' }, { SHERLOG_SERVICE: '' },
    { SHERLOG_COMMIT: 'main' }, { SHERLOG_COMMIT: '3f2a9c1;ls' }];
  for (const env of wrong) {
    const r = await run({ SHERLOG_GUARD_URL: refused.url, ...env });
    assert.equal(r.code, 1, JSON.stringify(env));
    assert.match(r.out, /^::error title=Not sent to Sherlog::(service must be a service's name, such as checkout|commit must be a commit SHA in hex)$/m);
  }
  assert.equal(refused.got.length, 1, 'only the first was sent');
  await refused.close();
  const gone = await run({ SHERLOG_GUARD_URL: refused.url }); // the server is closed: nothing answers
  assert.equal(gone.code, 1);
  assert.match(gone.out, /^::error title=Sherlog's deploy guard did not answer::/m);
  const unset = await run({ SHERLOG_GUARD_URL: refused.url, SHERLOG_GUARD_SECRET: '' });
  assert.equal(unset.code, 1);
  assert.match(unset.out, /^::error title=Not sent to Sherlog::the url and secret inputs are required$/m);
  for (const { out } of [unauthorized, gone]) assert.ok(!out.includes(SECRET));
});

test("the action hands its inputs to the script in its environment, never on a command line, and the secret's input is required", () => {
  const action = readFileSync(new URL('action.yml', ACTION), 'utf8');
  assert.match(action, /^runs:\n {2}using: composite\n/m);
  assert.match(action, /^ {6}run: "\$GITHUB_ACTION_PATH\/guard\.sh"$/m);
  for (const [input, env] of [['url', 'SHERLOG_GUARD_URL'], ['secret', 'SHERLOG_GUARD_SECRET'], ['service', 'SHERLOG_SERVICE'], ['commit', 'SHERLOG_COMMIT']]) {
    assert.match(action, new RegExp(`^ {8}${env}: \\$\\{\\{ inputs\\.${input} \\}\\}$`, 'm'), input);
  }
  assert.equal([...action.matchAll(/inputs\./g)].length, 4, 'each input is used once, in the environment');
  assert.match(action, /^ {2}secret:\n {4}description: .*secrets\.SHERLOG_GUARD_SECRET.*\n {4}required: true$/m);
  assert.match(action, /^ {2}commit:\n {4}description: .*\n {4}required: false\n {4}default: \$\{\{ github\.sha \}\}$/m);
});
