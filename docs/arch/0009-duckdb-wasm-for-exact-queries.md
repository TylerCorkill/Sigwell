---
type: adr
project: "[[sigwell]]"
summary: "Funnels, retention, paths and ad-hoc SQL run exactly in DuckDB-WASM in the user's browser over the Parquet archive, fetched through an authenticated query-Worker proxy with HTTP range requests."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Run funnels, retention and paths in DuckDB-WASM in the browser

## Context
Analytics Engine has no joins, samples, and keeps 3 months of data ([[0005-analytics-engine-as-interactive-store]]). Funnels, retention and identity questions need exact, joined data over any time range. Running that on a server would cost compute we don't have on the free plan.

## Decision
- Run funnels, retention, paths and ad-hoc SQL in **DuckDB-WASM in the browser** ([08](../08-stack-decisions.md) #4), over the Parquet archive ([[0006-parquet-archive-written-by-do-alarm]]).
- The browser reads files through the query Worker's archive proxy (`/api/archive`), which checks the user's role and passes `Range` through to R2.
- DuckDB removes duplicates by `messageId` and resolves identity at query time ([[0029-identity-resolved-at-read-time]]).

## Alternatives considered
- **ClickHouse SQL** (doc 02). Not free. It's the upgrade path, and loads the same files.

## Consequences
- Answers are exact, cover any time range, and cost us no compute.
- Long ranges take seconds rather than milliseconds. That's fine at ≤ 3M events/month; for big ranges, the DuckDB CLI can read the archive with a personal access token.
- The dashboard bundle carries DuckDB-WASM, and the proxy's session must survive token refreshes during a long query ([doc 06](../06-auth.md) §3).
