---
type: adr
project: "[[sigwell]]"
summary: "Trend and breakdown queries run on Workers Analytics Engine (3-month retention, may sample) using a versioned, append-only slot layout where double4 = n / sampleRate weights counts."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Workers Analytics Engine as the interactive query store, with a frozen layout

## Context
The dashboard needs sub-second trends and breakdowns. ClickHouse isn't on the free plan ([[0002-build-v0-on-cloudflare-free-plan]]). Analytics Engine is free, but it keeps data for 3 months, may sample at high write rates, has no joins, and has a fixed layout of 20 text and 20 number columns.

## Decision
- **Analytics Engine answers interactive trend and breakdown queries** ([08](../08-stack-decisions.md) #2). Exact or older answers come from DuckDB over the archive ([[0009-duckdb-wasm-for-exact-queries]]). Durable Object rollups keep plain counts forever.
- **Layout v1** ([doc 07](../07-event-schema.md) §4):
  - `index1` = project.
  - `blob1–12` = fixed dimensions. The user id is stored only as an HMAC.
  - `blob13–20` = per-project promoted properties, assigned in D1.
  - `double4` = the count weight, `n / sampleRate`. Counts are `SUM(_sample_interval * double4)`.
  - `double5` = the layout version.
  - `double6` = `receivedAt`.
- **The layout is frozen once published.** A change creates layout v2, and queries branch on `double5` for the 90 days both are live. Promoted-property slots are append-only, and a slot isn't reused until its old data has aged out.
- **Accepted for v0:** unique counts may count an anonymous visitor who signs up as two people on the day they sign up (doc 07 §9 Q3, answered with the doc's default). DuckDB is exact.

## Alternatives considered
- **ClickHouse** (doc 05, Stack 2). Not on the free plan. It's upgrade step 2 ([[0002-build-v0-on-cloudflare-free-plan]]).
- **R2 SQL or R2 Data Catalog.** Billed products, not needed for v0 (doc 00 §3.5).

## Consequences
- Breakdowns are approximate at high volume. Queries weight by `_sample_interval`, and charts show a "sampled" state.
- Detail older than 3 months is only available from the archive.
- Analytics Engine has no local version, so Overview trends and Insights stay empty in local development ([doc 11](../11-setup-guide.md)).
