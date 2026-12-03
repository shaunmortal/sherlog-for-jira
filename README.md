# Sherlog for Jira

**Verified root causes for incidents, proven by a real rollback, inside Jira.**

[Sherlog](https://sherlog-jade.vercel.app) is an AI on-call investigator: a Claude agent investigates an outage with
read-only tools and must cite the tool calls behind every suspect; plain code checks every citation, and the answer
is rolled back to see whether the outage stops. This Forge app brings it into Jira and Jira Service Management:

- **An issue panel.** Run a **live drill**: Sherlog breaks its own real eight-service system (in a cloud sandbox) with
  the fault you pick, investigates, and rolls its answer back on the running system. Or **Summon Moriarty**, a villain
  agent that chooses the service, the fault and a decoy to fool Sherlog. Or **investigate a sample outage** in one
  click (a recorded outage of an online shop, no file needed), or your own telemetry: attach a `sherlog-incident/1`
  JSON export of the outage (made from Prometheus) to the issue and Sherlog investigates it by itself.
- **An internal comment** with the verdict: the root cause and how sure, the proof by rollback, why not each other
  suspect, and drafts of the ticket note and the customer update, marked as drafts. Never shown to JSM customers.
- **A Rovo agent**, Sherlog: "What caused this incident?", "Why was it not the database?", "Run a Sherlog drill".
  It answers only from Sherlog's stored runs and never invents a root cause, and only about issues the person asking
  can see in Jira: Rovo passes the issue key from the chat, so every action first opens the issue as that person.

## How it works

```text
Issue panel / Rovo ──▶ resolver (seconds) ──▶ queue ──▶ consumer (up to 15 min) ──▶ Sherlog API
        ▲                                                   │  polls short requests
        └──────────── progress and verdict in app storage ◀─┘──▶ internal comment on the issue
```

Long work never runs in a resolver: the panel queues it, a queue consumer drives Sherlog's polled API to the end, and
the panel and Rovo read its progress from the app's storage. Delivery is at least once, so a repeated job is ignored.

| Module | What it does |
|---|---|
| `jira:issuePanel` | Start a drill, a Moriarty duel, the sample outage or an investigation of an attachment; watch it; read the verdict |
| `consumer` + queue | Runs a Sherlog investigation to the end and writes the comment |
| `rovo:agent` + 3 `action`s | Read the verdict, explain why not a service, start a drill |

Permissions: `read:jira-work` (the issue and its attachments), `write:jira-work` (the comment and the review's link),
`storage:app` (runs), `read:space:confluence` and `write:page:confluence` (the review, when you ask), and egress to
`https://sherlog-jade.vercel.app` only. [What is sent, kept and written](https://sherlog-jade.vercel.app/guide/privacy). Sherlog never changes anything in your systems.

## Develop

Node.js 22.23.4+ or 24.22.1+ and the Forge CLI (`npm install -g @forge/cli`).

```bash
npm install
npm test                                        # 20 tests: the client, the run, the comment, the access check; no login
forge login
forge register                                  # gives this copy its own app id
forge variables set --encrypt SHERLOG_PARTNER_KEY   # the key Sherlog's server trusts, so each site gets its own limits
forge deploy && forge install --site YOUR-SITE.atlassian.net --product jira
```

## Try it

1. Open any issue, find the **Sherlog** panel, pick a service and a fault, press **Break it for real**. About two
   minutes later the verdict and the rollback's result appear in the panel and as an internal comment.
2. Press **Summon Moriarty** to let the villain agent choose.
3. Press **Investigate a sample outage**: a recorded outage of an online shop, investigated in about a minute. Or
   attach [the same file](https://sherlog-jade.vercel.app/static/samples/checkout-outage.json) to an issue: Sherlog
   investigates it by itself, and posts the verdict as an internal comment.
4. With a verdict on the issue, press **Write it in Confluence** for a post-incident review, linked from the issue.
5. Ask Rovo's **Sherlog** agent (a new chat, with Sherlog picked): "What caused this incident?" or "Why not cart?".

## License

MIT
