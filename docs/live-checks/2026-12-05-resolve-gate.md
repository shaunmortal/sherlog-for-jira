# The one-click resolve gate on a live Jira site, 5 Dec 2026

Version 6.1.0 on the development environment, installed on a Jira Service Management site, signed in as a Jira admin.
Each step through Sherlog's own UI, and each result read back from Jira's REST API in the same browser.

| Step | What Jira answered |
|---|---|
| Settings: the incident project | Picked by itself: "Incidents (INC), company-managed" (its work type is "[System] Incident") |
| **Add the resolve gate for me** | "Added Sherlog fix check to "INC: Incident Management workflow for Jira Service Management": Cancel, Close, Resolve. Nothing else in the workflow changed." Read back: `forge:expression-validator` keyed `…/static/sherlog-fix-gate` on Cancel, Close and Resolve; Create kept its own `system:check-permission-validator` |
| A demo incident (INC-8), investigated from the demo store | "Root cause: frontend, deployed 4 minutes before the outage began", very likely |
| Resolve, before any fix check | HTTP 400: "Sherlog named frontend as the root cause and has not seen a fix work yet. In the Sherlog panel on this incident, request the rollback, then Verify the fix, or choose Resolve without the fix check and give a reason." |
| Request a rollback, then **Verify the fix** | "The fix is verified" |
| Resolve again | HTTP 204; status Completed. Settings: "Resolve gate: seen working on INC-8, just now. It let the transition through." |
| **Add the resolve gate for me** again | "The resolve gate is already on for INC" (nothing sent) |
| **Remove the gate** | "Resolve gate removed from INC". Read back: no validator left on Cancel, Close or Resolve; Create's own unchanged |

Not tried live: a shared workflow and Jira's built-in one (refused in the tests), and a team-managed project.
