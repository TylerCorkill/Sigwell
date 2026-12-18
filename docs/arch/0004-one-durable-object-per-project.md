---
type: adr
project: "[[sigwell]]"
summary: "Each project gets one SQLite-backed Durable Object that dedupes batches, keeps live windows and rollups, pushes to dashboards over hibernating WebSockets only from ingest(), and writes the daily archive, with a 500 MB size guard."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# One Durable Object per project for live data, push and archiving

## Context
Doc 02 used Redis for live aggregation plus a separate WebSocket gateway. The Cloudflare plan needed both, plus somewhere to build the daily archive, without a server that runs all the time.

A fact-check against Cloudflare's docs found two limits. A Durable Object that never sleeps uses most of the (unconfirmed) free awake-time allowance. And a SQLite-backed object holds at most **1 GB** on the free plan.

## Decision
One SQLite-backed `LiveDO` per project ([doc 00](../00-build-plan-cloudflare.md) §3.3) does all of the following:
- **Idempotent ingest:** `batches(key PRIMARY KEY, day, gz BLOB)` with `INSERT OR IGNORE` ([[0003-ack-after-r2-and-durable-object]]).
- **Live windows:** 10-second buckets kept for 15 minutes in SQLite, plus 1-second buckets in memory. The object can sleep between batches without losing the live view.
- **Push over hibernatable WebSockets** ([08](../08-stack-decisions.md) #16). Pushes happen **only inside `ingest()`**, at most once a second per channel, with **no timers or `setInterval`**, so the object can sleep.
- **Rollups:** `rollup_5m`, kept 30 days, and `rollup_day`, kept forever (counts only).
- **Archive writer:** a daily alarm at 00:05 UTC writes the Parquet archive ([[0006-parquet-archive-written-by-do-alarm]]).
- **Size guard:** above 500 MB of storage, `ingest()` logs an error and returns `503`, so SDKs buffer and retry rather than lose data. The alarm retries with backoff when it fails.

## Alternatives considered
- **Timer-driven push every second.** Simpler, but the object would never sleep and would use about 11K GB-s a day, roughly one busy project's worth of the free allowance.
- **A separate aggregator and gateway.** That is doc 02's Redis design, and there is no free equivalent on Cloudflare.
- **A Cron Trigger for the archive.** Workers Free cron jobs get 10 ms of CPU and 5 triggers per account. An alarm avoids both limits.

## Consequences
- Live charts update within 2 seconds of a batch, and stay quiet when no events arrive.
- Storage writes rise to about 35K a day at 3M events/month, under the free limit of 100K.
- A failing archive alarm makes storage grow until the 500 MB guard starts rejecting batches. This needs monitoring (the Pipeline health screen shows it).
- The object is defined in the query Worker ([[0035-live-do-hosted-in-query-worker]]).
