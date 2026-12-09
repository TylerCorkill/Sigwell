# @analytics/e2e (T32)

Playwright end-to-end test of the v0 pipeline on **local Miniflare** (no deployed environment, no Cloudflare token, no Access service token):

SDK page -> collector (`:8787`) -> R2 `incoming/` + LiveDO -> `/api/live` -> Overview live tile -> daily Parquet archive.

```sh
pnpm --filter @analytics/e2e test
```

builds the web SDK, copies `pulse.iife.js` into `fixtures/` (git-ignored), and lets Playwright start three servers (`reuseExistingServer` when not in CI):

| Server           | Command                                                                                                          | Port                       |
| ---------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------------- |
| Workers          | `bash tests/e2e/setup/start-workers.sh` (D1 migrations + seed, then `pnpm dev:workers` on `.wrangler/e2e-state`) | collector 8787, query 8788 |
| Dashboard        | `pnpm --filter @analytics/dashboard dev --port 5173 --strictPort` (`/api` proxied to 8788)                       | 5173                       |
| SDK fixture page | `node tests/e2e/setup/serve-fixtures.mjs 4173`                                                                   | 4173                       |

Specs (run in order: `pipeline` project, then `archive` which depends on it):

- `specs/v0-pipeline.spec.ts`: Clerk sign-in, live tile `connected`, 5 SDK pings 3 s apart; every ping must reach an `all:1s` tick (and the DOM counter) in < 2000 ms; the 5 events are found in local R2 `incoming/` with DuckDB. Skips itself between 23:55 and 00:10 UTC.
- `specs/v0-archive.spec.ts`: seeds 200 events for yesterday with T16's debug RPCs (`POST /api/__e2e/archive`), runs the archive and checks manifest, 200 distinct rows, doc 07 section 3 columns and Parquet key-value metadata. No browser, no Clerk.

Local Miniflare cannot cover Analytics Engine (a no-op under `wrangler dev`), so the AE-backed trend tile and the < 2 s target on real infrastructure belong to a preview smoke run (out of scope for T32).

## One-time setup

1. **Clerk dev instance**: create the user `e2e+clerk_test@example.com` (emails containing `+clerk_test` accept the fixed code `424242`; no password is stored). Note its user id (`user_...`).
2. `cp tests/e2e/.env.example tests/e2e/.env` and fill it in (`E2E_WRITE_KEY` is the plain key in `setup/seed-dev.sql`, `E2E_CLERK_USER_ID`, `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, `CLERK_JWT_KEY`).
3. `apps/query/.dev.vars` needs `CLERK_SECRET_KEY` and `CLERK_JWT_KEY` (T17). The `CLERK_PUBLISHABLE_KEY` var lives in `apps/query/wrangler.toml`.
4. `pnpm --filter @analytics/e2e exec playwright install chromium`
5. Write keys: `pnpm --filter @analytics/e2e make-key` generates a key and its SHA-256. The two committed keys in `setup/seed-dev.sql` (projects `e2e` = `prj_E2E00000000000000000000A` and `load` = `prj_LOAD0000000000000000000A`) were made this way. Write keys are public by design. `start-workers.sh` renders the seed with your `E2E_CLERK_USER_ID` into `.wrangler/e2e-seed.sql` (git-ignored) and applies it on every start; locally the state in `.wrangler/e2e-state` is kept between runs (CI wipes it).

Without Clerk keys, `pnpm --filter @analytics/e2e test` still runs the archive spec (the pipeline spec skips itself locally; in CI missing keys fail the run).

## Dev-only routes

`apps/query/src/dev/e2e-routes.ts` mounts `GET /api/__e2e/r2/list`, `GET /api/__e2e/r2/get`, `POST /api/__e2e/archive`. They answer `404 {"error":"not_found"}` unless `ENVIRONMENT === 'dev'` (unit-tested in `apps/query/test/e2e-routes.test.ts`). The POST still passes the global Origin check, so callers send `Origin: http://localhost:5173`.

## Clerk-free partial check

`pnpm --filter @analytics/e2e smoke:local` replaces the dashboard and browser with a Node WebSocket that authenticates with a throwaway RSA key (not the real Clerk). It checks collector `200` -> LiveDO tick on `/api/live` -> R2 `incoming/` via DuckDB and prints the 5 latencies. Setup:

```sh
pnpm --filter @analytics/e2e smoke:local -- --init       # writes apps/query/.dev.vars (refuses if it exists) + .wrangler/e2e-stub-private.pem
E2E_CLERK_USER_ID=user_local_e2e bash tests/e2e/setup/start-workers.sh   # restart the Workers so they read .dev.vars
E2E_APP_URL=http://localhost:8788 E2E_WRITE_KEY=<key> E2E_CLERK_USER_ID=user_local_e2e pnpm --filter @analytics/e2e smoke:local
```

It does not test the dashboard DOM or the Clerk sign-in.

## DuckDB CLI check of an archive file

After the archive spec, the Parquet file is under `tests/e2e/test-results/<spec dir>/archive/` (flat file names). With the [DuckDB CLI](https://duckdb.org/docs/installation):

```sh
F=tests/e2e/test-results/specs-v0-archive-*/archive/*events.parquet
duckdb -markdown -c "
SELECT count(*), count(DISTINCT messageId) FROM read_parquet('$F');
DESCRIBE SELECT * FROM read_parquet('$F');
SELECT decode(key) AS key, decode(value) AS value FROM parquet_kv_metadata('$F');"
```

`scripts/verify-archive.sh <file.parquet>` (T16) runs a longer version.

## CI

The `e2e` job in `.github/workflows/ci.yml` is skipped until the GitHub repo variable `E2E_ENABLED` is `true`. Set it (`gh variable set E2E_ENABLED --body true`) once the secrets `E2E_WRITE_KEY`, `E2E_CLERK_USER_ID`, `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` and `CLERK_JWT_KEY` exist.
