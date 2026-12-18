---
type: adr
project: "[[sigwell]]"
summary: "D1 is accessed through Kysely with the kysely-d1 dialect, with hand-written SQL migrations in infra/migrations/ and hand-kept TypeScript table types in packages/db."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Use Kysely for D1 access

## Context
D1 is the metadata store ([doc 00](../00-build-plan-cloudflare.md)). Because users live in Clerk ([doc 06](../06-auth.md)), D1 only holds projects, members, API keys, the audit log, the user cache and app metadata.

[Doc 08](../08-stack-decisions.md) item #8 (D1 access layer) was left **open** twice, with Drizzle recommended, and follow-up 5 says it had to be picked before the first migration was written. It was decided on 2026-12-08, when the v0 tickets were broken down (`tickets/_context.md`, item 3).

## Decision
- The collector and query Workers access D1 through **Kysely** with the **`kysely-d1`** dialect (`kysely ^0.28`, `kysely-d1 ^0.4`).
- The shared package `@analytics/db` (`packages/db`) holds:
  - `createDb()` (`src/client.ts`). It is cheap to call per request because there is no connection pool. It takes a structural `D1Like` binding, so each app's `wrangler types` D1 type is accepted.
  - The Kysely `Database` interface (`src/schema.ts`). It is a hand-written mirror of the SQL migrations, with snake_case columns and epoch-millisecond timestamps. It uses no `Generated<>` except for columns that have SQL defaults.
- **Migrations are hand-written SQL** in `infra/migrations/NNNN_name.sql`. They are applied with `wrangler d1 migrations apply`, which CI runs before each deploy (doc 08 #19).
- `TABLE_COLUMNS` and `test/schema.test.ts` catch drift between the SQL and the TypeScript types. Any migration must update `schema.ts` in the same PR.

## Alternatives considered
- **Drizzle ORM** (doc 08's recommendation). It defines the schema in TypeScript and generates migrations with drizzle-kit. We didn't pick it, so the SQL files stay the only source of truth for the schema and wrangler applies them directly.
- **Raw D1 prepared statements** (`env.DB.prepare(...)`). These need no dependency, but queries have no types and every row needs a manual cast.
- **Generating types with `kysely-codegen`** against a local D1. We left this to the implementer (`tickets/_context.md`). T07 chose hand-kept types plus a drift test.

## Consequences
- Queries are typed end to end, and the SQL Kysely builds is easy to predict. It stays close to what D1 actually runs.
- Every schema change touches two files: the migration and `schema.ts`. The drift test enforces this, but people still have to write both.
- Nothing generates migrations or rollbacks. A down-migration is a new forward SQL file.
- `kysely-d1` and `@cloudflare/workers-types` can drift apart. The one cast in `createDb()` absorbs this, but it should be checked when either package is upgraded.
- Every later ticket that adds a table (for example T40 `tracking_plans` and T50 `alert_rules`) follows the same pattern: a SQL migration, then the Kysely table interface and `TABLE_COLUMNS`.
