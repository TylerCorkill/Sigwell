# @analytics/db

D1 schema, migrations and the typed Kysely access layer (T07). Schema SQL lives in `infra/migrations/`, types in `src/schema.ts`.

## API

`createDb(env.DB)` returns `Kysely<Database>` (cheap per request; may be cached at module scope). Also exported: `newId(prefix)`, `sha256Hex`, `randomHex`, `randomBase62`, `parseJsonArray`, `toJsonArray`, `TABLE_COLUMNS`, `PUBLIC_PROJECT_COLUMNS` and the row types (`Project`, `NewProject`, `ApiKey`, ...).

**`projects.hmac_secret` must never reach an API response.** API handlers select explicit columns: `db.selectFrom('projects').select(PUBLIC_PROJECT_COLUMNS)` (type `PublicProject`). Only the collector's AE writer (T12) selects `hmac_secret`. Never `selectAll()` on `projects` in API code.

## Conventions (every table, now and later)

- **Ids** are `<prefix>_` + 26-char ULID (Crockford base32, uppercase), made by `newId`. Prefixes: `prj` projects, `key` api_keys, `inv` invites, `aud` audit_log, `del` deletion_requests, `dsh` dashboards, `qry` saved_queries, `pp` promoted_properties. A new prefix is added to the union in `src/ids.ts`. User ids are Clerk's (`user_...`), stored as-is.
- **Timestamps** are `INTEGER` epoch milliseconds (UTC), columns end in `_at`; `NULL` = "not happened".
- **Booleans** are `INTEGER` 0/1 with `CHECK (x IN (0,1))`. **JSON** is `TEXT` (`*_json`, or documented, like `allowed_origins`/`scopes`; use `parseJsonArray`/`toJsonArray`). **Enums** are `TEXT` with a `CHECK`.
- **Foreign keys** are enforced by D1; children use `REFERENCES projects(id) ON DELETE CASCADE`.
- SQLite as D1 runs it: no `ALTER TABLE ... DROP CONSTRAINT`, no Postgres types.
- Column names stay snake_case in TypeScript.

## Adding a migration

```sh
pnpm db:new add_rate_limits    # creates infra/migrations/<next 4-digit>_add_rate_limits.sql
```

Never edit a migration after it is merged (wrangler records applied names in `d1_migrations`); add a new one. Update `src/schema.ts` **and** `TABLE_COLUMNS` in the same PR: `test/schema.test.ts` fails on drift. Remote apply is CI's job (T02).

## Local workflow

Local D1 state is the shared repo-root `.wrangler/state` (git-ignored). The query and collector Workers both use it (`pnpm dev:workers`) and their local `DB` bindings share one `database_id`, so the collector reads the same local database. Nothing to change in the collector's `wrangler.toml`.

| Script                  | What                                                              |
| ----------------------- | ----------------------------------------------------------------- |
| `pnpm db:migrate:local` | apply pending migrations to the local D1                          |
| `pnpm db:seed:local`    | seed `infra/seed/dev.sql` (idempotent; takes no args, local only) |
| `pnpm db:reset:local`   | wipe local D1, migrate, seed                                      |
| `pnpm db:new <name>`    | new migration file                                                |

Inspect: `pnpm exec wrangler d1 execute DB --local -c apps/query/wrangler.toml --persist-to .wrangler/state --command "select id, kind, key_prefix from api_keys"`.

## Seed values (local dev only, not secrets)

Owner is `SEED_OWNER_USER_ID` (default `user_local_dev_owner`; use your Clerk dev-instance `user_...` id once T17 exists).

- project `prj_01JDEV0000000000000000SEED` "Local dev"
- member: the owner, role `owner`
- write key `key_01JDEV0000000000000000SEED`, plaintext `wk_test_localdev00000000000000000`, environment `development`

## Tests

`pnpm --filter @analytics/db test` (Vitest + `@cloudflare/vitest-pool-workers`, migrations applied to a fresh test D1). The test `wrangler.toml` uses compatibility date `2026-08-01` because the pool's bundled workerd is older than T03's `2026-12-01`.
