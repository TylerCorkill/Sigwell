---
type: adr
project: "[[sigwell]]"
summary: "Stored rows keep anonymousId and userId as sent, identify/alias calls are stored as rows, and anonymous-to-known merges are computed at query time in DuckDB, never written into history."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Resolve user identity at read time, never in stored rows

## Context
If a merged `distinct_id` were written into each row, today's merge decisions would be frozen. A wrong merge, or a GDPR request to separate users, would mean rewriting history ([doc 07](../07-event-schema.md) §6 #9).

## Decision
- Store `anonymousId` and `userId` as sent. `identify` and `alias` calls are stored as rows.
- DuckDB joins them at query time to merge identities ([[0009-duckdb-wasm-for-exact-queries]]).
- Analytics Engine gets only an HMAC of `userId ?? anonymousId`.

## Alternatives considered
- **Resolving identity at ingest** (a `distinct_id` column). Rejected.

## Consequences
- Merges can be fixed or undone without rewriting history.
- Unique counts in Analytics Engine can double-count a visitor on the day they sign up. This is accepted for v0 ([[0005-analytics-engine-as-interactive-store]]).
- DuckDB does a join for identity-aware questions.
