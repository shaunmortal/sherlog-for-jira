# The signed incident record on a live Jira site, 6 Dec 2026

Development environment, a Jira Service Management site, a demo incident (INC-10) taken through the whole loop in the
Sherlog panel: investigated from the demo store, rollback requested (INC-11), fix verified.

| Step | What the panel said |
|---|---|
| After the verdict | "Record: 2 entries, intact"; **Check the record**: "Record intact: 2 entries, signed by this site's key 2526 cd03 e6a9 ddda." |
| After the rollback request and **Verify the fix** | "Record: 4 entries, intact" (each step appended in one Forge storage transaction) |
| **Export the record** | "Attached to this incident as sherlog-record-INC-10-20261206T065029Z.json" |

The export is [`2026-12-06-record-INC-10.json`](2026-12-06-record-INC-10.json): the public key, the chain head and four
signed entries, no secret. Checked outside Jira with Node alone:

```
$ node scripts/verify-record.mjs docs/live-checks/2026-12-06-record-INC-10.json \
    --key MCowBQYDK2VwAyEA/y0njZ2Fkzh9Qy6BuyAc2p1o88LtmkHUapCkdBe9cH8= \
    --head 8cf8f988fb53b7dbcc8c77acd3c5deaf8745820e013ce782720cf155acb1fc83
INC-10: Record intact: 4 entries, signed by this site's key 2526 cd03 e6a9 ddda.
#1 · 2026-12-06 06:47:59 UTC · Investigation started from monitoring, by automation
#2 · 2026-12-06 06:48:10 UTC · Verdict: root cause cache, very likely; cites c1, c2, c4; Evidence checked by code (passed), Explains all 3 abnormal services (passed)
#3 · 2026-12-06 06:49:39 UTC · Rollback of cache requested: INC-11, for ReplicaSet cache-nvgfg64qbg in namespace shop
#4 · 2026-12-06 06:49:54 UTC · Fix check: the outage stopped
The chain head given is entry 4 of 4: nothing up to it was changed or dropped.
```

The same file with one word changed (`"result":"cleared"` to `"result":"still going"`):

```
INC-10: Record not intact: entry 4 of 4 fails: its signature does not verify with this key: it was changed after it was signed.
```
