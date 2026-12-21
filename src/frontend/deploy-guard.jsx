import React, { useEffect, useState } from 'react';
import { Button, Code, CodeBlock, Inline, Label, SectionMessage, Stack, Text, Toggle } from '@forge/react';
import { invoke } from '@forge/bridge';

/** What src/deploy-guard.js answers: guard:get, then guard:secret (the secret, this once) and guard:mode.
    @typedef {{ error?: string, url?: string | null, secretAt?: number | null, failsClosed?: boolean, secret?: string, unread?: boolean }} GuardAnswer */

// the composite action this repository ships (.github/actions/sherlog-deploy-guard); a team can pin a commit SHA instead
const ACTION = 'shaunmortal/sherlog-for-jira/.github/actions/sherlog-deploy-guard@main';
const ABOUT = 'Deploy guard: before a deploy, GitHub Actions, Bitbucket Pipelines or any script asks Sherlog about the '
  + "service it deploys. While an open incident names that service as its root cause, and Sherlog's fix check has not "
  + 'cleared it nor has anyone signed off in the Sherlog panel, Sherlog answers 409 and the step fails, so the culprit '
  + 'is not deployed again before its fix is verified. Otherwise it answers 200.';
const ROTATES = 'Rotating makes a new one, and the old one stops working at once.';
// the header comes from standard input (curl -H @-), so the secret is on no command line
const AUTH = `printf 'Authorization: Bearer %s\\n' "$SHERLOG_GUARD_SECRET"`;

/** The step for a GitHub Actions job: the action reads the secret from the repository's secrets, never from here. */
const githubOf = (url) => ['- name: Ask Sherlog before deploying', `  uses: ${ACTION}`, '  with:', `    url: ${url}`,
  '    secret: ${{ secrets.SHERLOG_GUARD_SECRET }}', '    service: checkout   # the service this job deploys'].join('\n');
const bitbucketOf = (url) => ['- step:', '    name: Ask Sherlog before deploying', '    script:', '      - |',
  `        status=$(${AUTH} | curl -sS -o sherlog.txt -w '%{http_code}' -H @- \\`,
  `          -H 'Content-Type: application/json' --data-binary "{\\"service\\": \\"checkout\\", \\"commit\\": \\"$BITBUCKET_COMMIT\\"}" \\`,
  `          ${url})`, '        cat sherlog.txt; echo', '        test "$status" = 200'].join('\n');
const curlOf = (url) => `${AUTH} | curl -sS --fail-with-body -H @- -H 'Content-Type: application/json' \\\n`
  + `  --data-binary '{"service": "checkout"}' ${url}`;
const when = (at) => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

/** The deploy guard's part of the settings page: its address, its own secret (made here, shown once, rotatable),
    whether it fails closed (saved as it is switched), and the steps to paste into a pipeline. */
export function DeployGuard() {
  const [kept, setKept] = useState(/** @type {GuardAnswer | null} */ (null));
  const [secret, setSecret] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(null);

  useEffect(() => {
    invoke('guard:get').then((/** @type {GuardAnswer} */ r) => {
      if (r?.error) setNote({ appearance: 'error', title: 'The deploy guard could not be read', text: r.error });
      setKept(r?.error ? {} : r);
    }).catch(() => setKept({ unread: true })); // unread is not "none made": nothing here may replace a secret in use
  }, []);

  /** Ask the server; its error, or none, as a message. */
  const ask = async (key, payload) => {
    setBusy(true);
    const r = /** @type {GuardAnswer | null} */ (await invoke(key, payload).catch(() => null));
    setBusy(false);
    if (!r || r.error) setNote({ appearance: 'error', title: 'Not saved', text: r?.error || 'No answer from Sherlog. Try again.' });
    return r && !r.error ? r : null;
  };
  const makeSecret = async () => {
    const r = await ask('guard:secret');
    if (!r) return;
    setSecret(r.secret);
    setKept({ ...kept, secretAt: r.secretAt });
    setNote(null);
  };
  const switchMode = async () => {
    const r = await ask('guard:mode', { failsClosed: !kept.failsClosed });
    if (!r) return;
    setKept({ ...kept, failsClosed: r.failsClosed });
    setNote({ appearance: 'success', title: 'Saved', text: `The deploy guard now fails ${r.failsClosed ? 'closed' : 'open'}.` });
  };

  if (!kept) return null;
  if (kept.unread) return <SectionMessage appearance="error" title="The deploy guard could not be read"><Text>Open this page again in a minute. Nothing was changed.</Text></SectionMessage>;
  return (
    <Stack space="space.100">
      <Text>{ABOUT}</Text>
      {kept.url ? (
        <Stack space="space.050">
          <Text>Deploy guard&apos;s address, to POST to:</Text>
          <Code>{kept.url}</Code>
        </Stack>
      ) : <Text>Sherlog could not get the deploy guard&apos;s address from Forge just now. Open this page again in a minute.</Text>}
      <Text>{kept.secretAt ? `Deploy guard's secret: made ${when(kept.secretAt)}. ${ROTATES}`
        : 'No deploy guard secret yet: the guard refuses everything until you make one.'}</Text>
      <Inline space="space.100">
        <Button isDisabled={busy} onClick={makeSecret}>{kept.secretAt ? "Rotate the deploy guard's secret" : "Make the deploy guard's secret"}</Button>
      </Inline>
      {secret && (
        <SectionMessage appearance="warning" title="Copy the deploy guard's secret now: Sherlog shows it once">
          <Code>{secret}</Code>
          <Text>Keep it in your pipeline&apos;s secrets as SHERLOG_GUARD_SECRET. Callers send it as Authorization: Bearer and the secret.</Text>
        </SectionMessage>
      )}
      <Stack space="space.050">
        <Inline space="space.100" alignBlock="center">
          <Toggle id="sherlog-guard-closed" isChecked={kept.failsClosed === true} isDisabled={busy} onChange={switchMode} />
          <Label labelFor="sherlog-guard-closed">Deploy guard: fail closed</Label>
        </Inline>
        <Text size="small">
          Off unless you turn it on, and saved as you switch it. When Sherlog cannot read its records or Jira, the guard
          then holds the deploy (503) instead of letting it through (200, with words saying it could not check).
        </Text>
      </Stack>
      {note && <SectionMessage appearance={note.appearance} title={note.title}><Text>{note.text}</Text></SectionMessage>}
      {kept.url && (
        <Stack space="space.050">
          <Text>
            GitHub Actions: add this step before the deploy, with the secret in the repository&apos;s secrets as
            SHERLOG_GUARD_SECRET. It sends the commit too, and fails the job on any answer but 200.
          </Text>
          <CodeBlock language="yaml" text={githubOf(kept.url)} />
          <Text>Bitbucket Pipelines: add this step before the deploy, with the secret as a secured repository variable, SHERLOG_GUARD_SECRET.</Text>
          <CodeBlock language="yaml" text={bitbucketOf(kept.url)} />
          <Text>Anything else: this fails on any answer but 200.</Text>
          <CodeBlock language="bash" text={curlOf(kept.url)} />
        </Stack>
      )}
    </Stack>
  );
}
