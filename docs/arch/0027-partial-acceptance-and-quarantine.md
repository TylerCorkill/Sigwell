---
type: adr
project: "[[sigwell]]"
summary: "The collector validates per event, quarantines invalid events to rejected/ with a reason and returns 200 with a per-event rejected list, and SDKs retry based on error.retryable/split, not on status codes."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Accept batches partially, quarantine bad events, and drive retries by retryable

## Context
With a whole-batch `400`, one malformed event drops 19 good ones, and silently dropping bad events hides SDK bugs. Mobile SDK versions stay in use for years, so retry logic built into them can't be changed later ([doc 07](../07-event-schema.md) §2, §6 #6–7).

## Decision
- **Validate per event.** Invalid events go to `rejected/project_id=<id>/dt=…/<batchKey>.ndjson.gz` (kept 90 days) with a reason, *before* the `200`. The valid rest of the batch continues.
- The `200` body lists `accepted`, `rejected: [{index, code, …}]` and `warnings`. `400` is only for a body that isn't JSON or has no `batch` array.
- **SDKs branch on `error.retryable` and `split`,** never on a hard-coded table of status codes: `413` with `split: true` means halve the batch and resend; `401`/`403` mean drop and stop; `429`/`503` mean retry with backoff and jitter.
- Tracking-plan violations never drop data. They're recorded in `enriched.plan` and returned as `warnings`.

## Alternatives considered
- **Whole-batch rejection.** Loses good events.
- **Silently dropping bad events.** Hides bugs.

## Consequences
- The collector can add error codes without releasing a new SDK.
- One more R2 prefix to store and look after.
