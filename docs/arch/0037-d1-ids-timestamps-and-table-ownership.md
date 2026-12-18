---
type: adr
project: "[[sigwell]]"
summary: "D1 rows use prefixed ULID ids (prj_<ULID>), INTEGER epoch-millisecond timestamps everywhere, and each table is created by a migration in the ticket that owns it rather than up front."
status: accepted
date: 2026-12-09
supersedes:
superseded_by:
---
# D1 conventions: ULID-prefixed ids, epoch-ms timestamps, tables created by their owning ticket

## Context
Conventions shared across many tickets needed settling once, during ticket review (`tickets/_context.md`). They build on [[0001-use-kysely-for-d1-access]].

## Decision
- **Ids:** `newId(prefix)` in `@analytics/db` gives `<prefix>_<ULID>` (a 48-bit millisecond timestamp plus 80 random bits, Crockford base32), for example `prj_01JEXW…`.
- **Timestamps in D1 are INTEGER epoch milliseconds,** never TEXT. API responses convert them to ISO strings.
- **v0 migrations create only** `projects`, `members`, `api_keys` and `user_cache`. Each later table is created by its owning ticket's migration (for example `tracking_plans` in T40, `audit_log` in T43).
- Shared helpers (`sha256Hex`, `randomHex`, `randomBase62`, `createDb`) live in `@analytics/db`. API responses use `PUBLIC_PROJECT_COLUMNS`, so the per-project HMAC secret is never returned.

## Alternatives considered
- **TEXT timestamps.** Ruled out ("Never TEXT", `tickets/_context.md`).
- No other alternatives are recorded. These were settled as conventions while the tickets were reviewed.

## Consequences
- Ids sort by creation time. Nothing may parse meaning out of them ([[0034-event-naming-conventions]]).
- The schema grows one migration at a time.
