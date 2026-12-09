# 10 — v0 end-to-end test, load test and free-tier budget check (T32)

**Status: harness built and run locally; the deployed `preview` load runs have not happened.** They need a Cloudflare account (not available when this was written), so every Cloudflare number below is **pending**, not estimated. Nothing here is a measurement unless it says where it came from. Fill the "Pending" cells from the commands in "Needs account".

| Field | Value |
|---|---|
| Date of local checks | 2026-12-09 |
| Git SHA measured | local work on the T32 branch; preview SHA: **pending** |
| Environment (local checks) | `wrangler dev --local` (collector :8787, query :8788) on one persist dir, macOS, Node 26 |
| Environment (load runs) | `preview` (Cloudflare Free account): **pending** |

## 1. What exists

- `tests/e2e/` (`@analytics/e2e`): Playwright specs `v0-pipeline.spec.ts` (Clerk sign-in, live tile, 5 pings, R2 `incoming/` via DuckDB) and `v0-archive.spec.ts`; CI job `e2e` in `.github/workflows/ci.yml`. See `tests/e2e/README.md`.
- `scripts/load/` (`@analytics/scripts`): `v0-load.ts`, `traffic-model.ts`, `cf-metrics.ts`, `alarm-cpu.ts`, `verify-archive.ts`. See `scripts/load/README.md`.
- `apps/query/src/dev/e2e-routes.ts`: dev-only routes (404 unless `ENVIRONMENT === 'dev'`, unit-tested).

## 2. Local results (Miniflare)

### Archive spec (`pnpm --filter @analytics/e2e test:archive`): passed

200 events seeded for yesterday through `POST /api/__e2e/archive`; manifest valid (`checkArchiveManifest`), `schemaVersion: 1`, `dt` matches, newest file `events` = 200 = Parquet rows, 200 distinct `messageId`, doc 07 section 3 columns, key-value metadata present.

DuckDB read of that file (**run through `@duckdb/node-api`, not the DuckDB CLI**: the CLI is not installed on the machine that built this; rerun the README's CLI command by hand and replace this paste):

```
events=200  distinct_message_ids=200
messageId VARCHAR, event VARCHAR, timestamp TIMESTAMP WITH TIME ZONE, receivedAt TIMESTAMP WITH TIME ZONE,
ingest STRUCT(endpoint VARCHAR, batchKey VARCHAR, ..., flags VARCHAR[]), enriched STRUCT("version" INTEGER, ua STRUCT(...), ...),
properties VARCHAR, traits VARCHAR, context VARCHAR, schemaVersion INTEGER ...
row_schema_version = 1
enrichment_version = 1
writer = pulse-live-do hyparquet-writer@0.18.6
```

(The ticket says `timestamp` as `TIMESTAMP`; DuckDB reports `TIMESTAMP WITH TIME ZONE` for Parquet UTC timestamps; the spec asserts `^TIMESTAMP`.)

### Live latency, Clerk-free partial run (`smoke:local`): 5 pings

Collector `200` (`accepted: 1`) to the first `all:1s` tick containing `e2e_ping` on `/api/live`, Node-side clock, **local only**:

`63, 23, 20, 15, 8 ms` (all < 2000 ms). 5 of 5 events found in local R2 `incoming/` with DuckDB. This did **not** include the dashboard DOM or Clerk sign-in, so the Playwright pipeline spec itself has **not been run** (needs Clerk dev keys). The deployed figure belongs to the out-of-scope preview smoke run.

### Load script against local Miniflare (smoke only)

`--minutes 1 --no-time-guard`: 70 events, 6 batches, `{"200": 6}`, `acceptedNew` 70, client latency p50 33 ms / p99 62 ms (local, not a Cloudflare figure). Ctrl-C after 25 s wrote the results JSON with `"interrupted": true` and exited 130. `--dry-run --minutes 5`: 337 events in 28 batches (1.12 events/s; the 10 s timer flushes most batches at this rate, about 12 events each).

## 3. Needs account: run order

1. Deploy `preview` at the commit to measure; record SHA here. Apply the seed to preview D1 (`scripts/load/README.md`).
2. Day 1, 00:30-22:30 UTC: `pnpm --filter @analytics/scripts load -- --minutes 60` (run A). Then `cf-metrics` for its window. Evening: `wrangler tail pulse-query-preview --env preview --format json >> scripts/load/results/<dt>-alarm-tail.jsonl` until 01:30 UTC.
3. Day 2, after 01:30 UTC: `alarm-cpu`, `verify-archive` (run A). Same day: run B (`--burst-multiplier 10 --burst-minutes 5`), then the same steps the following day.
4. Paste outputs into section 4 and fill the table in section 5.

## 4. Load results (run A / run B): pending

Results JSON summary, `cf-metrics` output, `alarm-cpu` output and `verify-archive` output for each run go here. None exist yet.

## 5. Measured vs budget

Limits are the values currently in doc 00 section 8 (T04 confirmed DO duration 13K GB-s/day, D1 and others). Per-day numbers come from run A only (1 h x 24); run B is used for CPU p99 and error checks.

| Resource | Doc 00 section 8 limit | Measured in 1 h | Extrapolated to 24 h at 3M/mo | % of limit | Pass? |
|---|---|---|---|---|---|
| Collector CPU p99 per request, run A | 10 ms | pending | n/a | pending | Pending |
| Collector CPU p99 per request, run B (burst) | 10 ms | pending | n/a | pending | Pending |
| Collector errors (A: no status >= 500; B: only `503` retryable; no non-success invocations) | 0 | pending | n/a | n/a | Pending |
| Worker requests/day (collector + query) | 100K | pending | pending | pending | Pending |
| DO requests/day | 100K | pending | pending | pending | Pending |
| DO duration/day | 13K GB-s | pending | pending | pending | Pending |
| DO SQLite rows written/day (run window x 24 + archive run) | 100K | pending | pending | pending | Pending |
| AE data points (written = new accepted events, +-1 %) | 100K/day (ceiling, not pass/fail) | pending | pending | pending | Pending |
| Archive alarm CPU, run A's day | DO CPU per invocation (doc 00 section 8; 30 s per request/alarm, no lower Free value found) | pending | as measured | pending | Pending (will be "Not measured" if only `archive_cpu_ms` is available) |
| Archive alarm CPU, run B's day | same | pending | as measured | pending | Pending |
| Data loss (`verify-archive`), A and B | equal | pending | n/a | n/a | Pending |
| Live latency, 5 pings (local Miniflare) | < 2000 ms | 63, 23, 20, 15, 8 ms (Clerk-free partial run, section 2) | n/a | n/a | Pass for the partial run; the Playwright pipeline spec is not yet run |

## 6. Follow-up tickets proposed

- **Run the preview load tests A and B and fill doc 10** (ops): everything in section 3; needs a Cloudflare account and the Clerk dev instance.
- **Run the Playwright pipeline spec and DuckDB CLI check once with real Clerk dev keys** (ops): confirms the DOM assertions (`live-tile`, `live-counter-value`) and replaces the node-api paste in section 2.
- **Confirm `cf-metrics.ts` GraphQL field names with introspection** (ops): the queries were written from the published dataset names without a token.
- **Preview smoke run of the e2e test through Cloudflare Access** (ops, out of scope for T32): the AE-backed trend tile and the < 2 s live target on real infrastructure.
- **Repeat the archive-alarm CPU measurement on a second load night** if the first night has only the `archive_cpu_ms` fallback (ops).
