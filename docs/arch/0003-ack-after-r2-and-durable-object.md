---
type: adr
project: "[[sigwell]]"
summary: "The collector returns 200 only after a batch is written to R2 (keyed by a hash of its messageIds) and to the project's Durable Object (INSERT OR IGNORE), so retries are idempotent and no acknowledged event is lost."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Acknowledge a batch only after R2 and the Durable Object both hold it

## Context
Doc 02 acknowledges a batch only after Kafka has it (`acks=all`). The Cloudflare plan ([[0002-build-v0-on-cloudflare-free-plan]]) has no Kafka, but still needs the same promise: an SDK may drop events only once the server has stored them safely. Retries must never double-count.

## Decision
Write path, from [doc 00](../00-build-plan-cloudflare.md) §2:
1. **Durable write 1:** gzip the batch to NDJSON and put it to `incoming/project_id=<id>/dt=YYYY-MM-DD/<sha256 of sorted messageIds>.ndjson.gz`. A retried batch hashes to the same key and overwrites the same object.
2. **Durable write 2:** call `LiveDO.ingest()` on the project's Durable Object. It does `INSERT OR IGNORE` on the batch key and returns `isNew`. A retry changes nothing.
3. **Derived write:** only if `isNew`, write one Analytics Engine data point per event. This is fire-and-forget and is never the ack point.
4. Return `200` only after writes 1 and 2 succeed. Otherwise return `503`, and the SDK retries.

The goal is idempotency, not exactly-once delivery. DuckDB also removes duplicates by `messageId` at read time.

## Alternatives considered
- **Kafka with `acks=all`** (doc 02). Not available on the free plan.
- **Cloudflare Queues as the buffer.** About 10K operations a day on Free (roughly 3.3K messages), with 24-hour retention (doc 00 §5). R2 plus the Durable Object replace it.
- **Pipelines.** It has no Free allowance (doc 00 §3.5, [doc 10](../10-free-tier-verification.md)), and v0 doesn't need it.

## Consequences
- Every `200` means two copies exist. `incoming/` keeps 30 days through an R2 lifecycle rule, so for a month every event exists in two places.
- **The batch-key formula is frozen.** Changing it breaks dedupe; if it ever must change, run both formulas for 30 days ([doc 07](../07-event-schema.md) §7).
- A Durable Object outage after the R2 write returns `503`. The retry overwrites the same R2 object, so nothing is duplicated (the v0 simulator demonstrates this).
