---
type: adr
project: "[[sigwell]]"
summary: "v0 runs entirely on Cloudflare's free plan (Workers, R2, Durable Objects, Analytics Engine, D1, Pages) with a ~3M events/month ceiling, and doc 02's Kafka/ClickHouse design stays the scale-out target."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Build v0 on Cloudflare's free plan only

## Context
The first architecture ([doc 02](../02-architecture.md)) used Kafka, ClickHouse, Redis and Iceberg. The hosting and cost work ([docs 03–05](../05-free-tier.md)) then recommended a single ClickHouse box (doc 05, Stack 2) as the cheapest start. This is a personal project, so the goal became $0 a month with no servers to run, no card on file, and nothing that sleeps.

## Decision
- Build v0 entirely on **Cloudflare's free plan** ([doc 00](../00-build-plan-cloudflare.md), [08](../08-stack-decisions.md) #1):
  - Workers for the collector and the query API.
  - R2 for the durable buffer and the permanent archive.
  - One Durable Object per project ([[0004-one-durable-object-per-project]]).
  - Workers Analytics Engine as the interactive store ([[0005-analytics-engine-as-interactive-store]]).
  - D1 for metadata, and Pages for the dashboard.
- Keep doc 02's structure: one durable write before the ack, then three reads (live push, interactive queries, an archive kept forever in open formats). Doc 02's components map one-to-one onto Cloudflare products (doc 00 §1).
- **Upgrade path, with nothing migrated in place** (doc 00 §9):
  1. Workers Paid ($5/month) at ~3M events/month.
  2. ClickHouse loading the same R2 files at ~15M events/month.
  3. The doc 02 design, replayed from R2, at ~500M events/month.

## Alternatives considered
- **A ClickHouse box** (doc 05, Stack 2). It was the earlier recommendation. Doc 00 now names it as upgrade step 2.
- **The full doc 02 design from day one.** Too much to run and pay for at this volume.
- **Taking doc 05's Cloudflare-only option as written.** That option was essentially a traffic counter: no live push, no funnels, and about 3 months of data. It was extended with the Durable Object and DuckDB-WASM to keep doc 02's capabilities.

## Consequences
- $0 a month. Hitting a limit returns errors, never a bill.
- **The ceiling is ~3M events/month,** set by Analytics Engine's 100K writes a day.
- One vendor for compute. Leaving Cloudflare means rewriting the Workers, but the data stays portable: R2 has an S3 API, files are Parquet and NDJSON, and the SDK speaks the Segment Spec.
- Every free-tier limit the design relies on is listed in doc 00 §8 and checked in [doc 10](../10-free-tier-verification.md). Free-tier limits change, so they need rechecking.
