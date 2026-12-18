---
type: adr
project: "[[sigwell]]"
summary: "The LiveDO class is defined and migrated in the query Worker (pulse-query), and the collector reaches it through a cross-script Durable Object binding (script_name)."
status: accepted
date: 2026-12-09
supersedes:
superseded_by:
---
# Host the Live Durable Object in the query Worker

## Context
Both Workers talk to the per-project Durable Object ([[0004-one-durable-object-per-project]]). The collector calls `ingest()`. The query Worker serves `/api/live` WebSockets and reads rollups. Only one Worker can own the class and its migrations (T03, T14).

## Decision
- `LiveDO` is a SQLite-backed class exported from `apps/query`, which owns the `new_sqlite_classes` migration.
- The collector binds `LIVE_DO` with `script_name` set to `pulse-query`, `pulse-query-preview` or `pulse-query-dev`, and has no migrations for it.
- Locally, the two Workers run as **two separate `wrangler dev` processes**, which find each other through wrangler's dev registry.

## Alternatives considered
- **One multi-config `wrangler dev`.** Only the first Worker would be reachable over HTTP, so the query API would be unreachable from the browser.

## Consequences
- The query Worker must be deployed before, or together with, the collector.
- Alerting (T50) also runs inside the Durable Object, in the query Worker, using its `DB` binding.
