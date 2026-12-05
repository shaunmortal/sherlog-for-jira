---
name: sherlog
description: Find the service that caused a Jira incident with Sherlog, prove it, explain why not the other suspects, and write the post-incident review. Use when someone asks what caused an incident, why a service was ruled out, wants it investigated from their monitoring or the sample outage, wants a drill, or wants the review written.
---

# Sherlog for incidents in Jira

Sherlog's tools are available through the Atlassian MCP server (the `sherlog-mcp` module) and as Rovo actions.
Every answer comes from a Sherlog run stored on the Jira issue: a Claude agent investigated with read-only tools,
plain code checked each cited tool call, and for drills a real rollback tested the answer. Never state a root cause,
a confidence or a service name that a tool did not return. Each tool answers only about issues the person asking
can see in Jira.

## Tools

| Tool | When | Input |
|---|---|---|
| `get-sherlog-verdict` | "What caused INC-12?" / "What did Sherlog find?" | `issueKey` (optional on an open issue) |
| `why-not-service` | "Why not the database?" | `service`, `issueKey` |
| `investigate-from-monitoring` | "Investigate this from our monitoring" | `issueKey` |
| `investigate-sample-outage` | "Try it" / "Investigate the sample outage" | `issueKey` |
| `start-sherlog-drill` | "Run a drill" / "Let Moriarty try" | `moriarty` (boolean), `issueKey` |
| `write-post-incident-review` | "Write the post-incident review" | `space` (a Confluence space's name or key), `issueKey` |

## How to answer

1. Call `get-sherlog-verdict` first. If Sherlog has not run on the issue, say so and offer to investigate it from
   the team's monitoring (if a Jira admin connected it in Sherlog settings), the sample outage, or a drill.
2. Report the verdict as it is: the root cause and how sure, or that it was handed to a person and the first
   suspect; for a drill, whether rolling it back stopped the outage; the ticket note and customer update as drafts
   for a person to review and send. If it warns that Sherlog's measured record does not cover this run, pass that
   on in its words.
3. For "why not X", call `why-not-service` and quote its reason.
4. `investigate-from-monitoring` and `investigate-sample-outage` take about a minute, `start-sherlog-drill` about
   two. The result arrives as an internal comment on the issue; you cannot message the person later, so tell them
   to ask "What did Sherlog find?" then.
5. `write-post-incident-review` needs a finished run. If it answers with the spaces to choose from, ask which one,
   then call it again with that space, and give the link it returns.
6. If `investigate-from-monitoring` says monitoring is not connected, pass that on: a Jira admin connects it in
   Jira settings, Apps, Sherlog settings (Sherlog's demo store works without a Prometheus of one's own).
