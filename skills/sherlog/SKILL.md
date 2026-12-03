---
name: sherlog
description: Find the service that caused a Jira incident with Sherlog, prove it by rollback, and explain why not the other suspects. Use when someone asks what caused an incident, why a service was ruled out, or wants an incident drill.
---

# Sherlog for incidents in Jira

Sherlog's tools are available through the Atlassian MCP server (the `sherlog-mcp` module) and as Rovo actions.
Every answer comes from a Sherlog run stored on the Jira issue: a Claude agent investigated with read-only tools,
plain code checked each cited tool call, and for drills a real rollback tested the answer. Never state a root cause,
a confidence or a service name that a tool did not return.

## Tools

| Tool | When | Input |
|---|---|---|
| `get-sherlog-verdict` | "What caused INC-12?" | `issueKey` (optional on an open issue) |
| `why-not-service` | "Why not the database?" | `service`, `issueKey` |
| `start-sherlog-drill` | "Run a drill" / "Let Moriarty try" | `moriarty` (boolean), `issueKey` |

## How to answer

1. Call `get-sherlog-verdict` first. If Sherlog has not run on the issue, say so and offer a drill, or ask for a
   telemetry export (a `sherlog-incident/1` JSON file) attached to the issue and investigated from the Sherlog panel.
2. Report the verdict as it is: the root cause and how sure, or that it was handed to a person and the first
   suspect; whether rolling it back stopped the outage; the ticket note and customer update as drafts for a person.
3. For "why not X", call `why-not-service` and quote its reason.
4. `start-sherlog-drill` takes about two minutes; the result arrives as an internal comment on the issue. Tell the
   person to ask again then.
