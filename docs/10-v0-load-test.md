# 10 — v0 end-to-end test, load test and free-tier budget check (T32)

**Status (2026-12-11): harness built, end-to-end specs pass locally with real Clerk keys, and the preview account exists. The preview load runs A and B are done by hand with the runbook in section 3; T32 closed on 2026-12-11 with those runs left to the owner. Cloudflare numbers below stay **pending** until a run fills them in; nothing here is a measurement unless it says where it came from.**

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

`63, 23, 20, 15, 8 ms` (all < 2000 ms). 5 of 5 events found in local R2 `incoming/` with DuckDB. This did **not** include the dashboard DOM or Clerk sign-in, so it was not the Playwright pipeline spec (that one is below, run later with Clerk dev keys). The deployed figure belongs to the out-of-scope preview smoke run.

### Pipeline spec with real Clerk dev keys (`pnpm --filter @analytics/e2e test`): passed

2026-12-11, two cold runs (no Workers running beforehand), pipeline and archive specs 2 of 2 each time. Live latency from `flush()` to the `all:1s` tick, local Miniflare: `57, 29, 22, 20, 22 ms` and `63, 21, 21, 22, 22 ms` (all < 2000 ms). Before PR #12 every cold run failed with a `503` on the first SDK batch: Playwright waited only for the query Worker, while `dev:workers` starts the collector 6 s later, so the collector could not reach LiveDO yet. The Workers `webServer` now waits for the collector's `/healthz/do`.

### Load script against local Miniflare (smoke only)

`--minutes 1 --no-time-guard`: 70 events, 6 batches, `{"200": 6}`, `acceptedNew` 70, client latency p50 33 ms / p99 62 ms (local, not a Cloudflare figure). Ctrl-C after 25 s wrote the results JSON with `"interrupted": true` and exited 130. `--dry-run --minutes 5`: 337 events in 28 batches (1.12 events/s; the 10 s timer flushes most batches at this rate, about 12 events each).

## 3. Runbook: preview load runs by hand

Two runs on two different UTC days: **run A** (normal traffic, 60 min) and **run B** (the same plus a 10x burst in minutes 30-35). Each run needs three days of steps: the run itself on day 1, the overnight archive capture between day 1 and day 2, and the archive checks on day 2 after 01:30 UTC. Run B can start on run A's day 2, after run A's checks.

Free-plan limits are per account, so a run uses the same daily quota as production. At most **one load run per UTC day**, started between 00:30 and 22:30 UTC (the script refuses otherwise).

### 3.1 One-time setup

1. `cp scripts/load/.env.example scripts/load/.env` and fill in every value (the file is git-ignored):
   - `LOAD_INGEST_URL=https://ingest-preview.zeep.ooo`
   - `LOAD_PROJECT_ID=prj_LOAD0000000000000000000A`; `LOAD_WRITE_KEY` = the `display_key` of `key_LOAD…` in `tests/e2e/setup/seed-dev.sql` (write keys are public by design).
   - `CF_ACCOUNT_ID` = the account id (`pnpm exec wrangler whoami`).
   - `CF_ANALYTICS_TOKEN`: a Cloudflare API token with **Account → Account Analytics → Read** (dashboard → My Profile → API Tokens → Create Token → Custom token). The `pulse-ae-read` token used for `CF_AE_API_TOKEN` already has exactly this permission and can be reused.
   - `CF_COLLECTOR_SCRIPT=pulse-collector-preview`, `CF_QUERY_SCRIPT=pulse-query-preview`, `AE_DATASET=pulse_events_preview`. `CF_DO_NAMESPACE_ID` is optional.
   - `R2_BUCKET=pulse-events-preview`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`: dashboard → R2 Object Storage → Manage API tokens → Create API token, permission **Object Read only**, scoped to `pulse-events-preview`.
2. The `load` project must exist in preview's D1. It is in the same seed as the e2e project, so if `pnpm infra:preview-seed` already ran, skip this. Otherwise (writes to preview D1, so the owner runs it):
   ```sh
   sed "s/__E2E_CLERK_USER_ID__/<the e2e Clerk user id>/g" tests/e2e/setup/seed-dev.sql > .wrangler/e2e-seed.sql
   pnpm exec wrangler d1 execute pulse-meta-preview --env preview --remote -c apps/query/wrangler.toml --file .wrangler/e2e-seed.sql
   ```
3. Check: `curl https://ingest-preview.zeep.ooo/healthz` returns `"env":"preview"`, and `pnpm --filter @analytics/scripts load -- --dry-run --minutes 1` prints a batch count.

### 3.2 Day 1: the run

1. Note the SHA deployed to preview (`gh run list --branch main --limit 1`, the last green `ci` run deploys preview) and write it in the table at the top of this doc.
2. Start the run and **write down the start time in UTC** (`date -u`):
   - Run A: `pnpm --filter @analytics/scripts load -- --minutes 60`
   - Run B: `pnpm --filter @analytics/scripts load -- --minutes 60 --burst-multiplier 10 --burst-minutes 5`

   The machine has to stay awake for the 60 minutes. Ctrl-C ends early and still writes results (`"interrupted": true`); an interrupted run doesn't count for the budget table.
3. When it ends, note the results file it prints (`scripts/load/results/<ISO start>.json`). From it, write down `loadRunId`, `acceptedNew`, the status counts and the client latency.
4. Cloudflare metrics for the run window (start and end in UTC, ISO format), any time in the next few days:
   ```sh
   pnpm --filter @analytics/scripts cf-metrics -- --from <start ISO> --to <end ISO> --ae-new-events <acceptedNew>
   ```
   On the first real run, if a GraphQL field is rejected, `--introspect <Type>` lists that type's real field names; fix `cf-metrics.ts` and rerun.

### 3.3 Night after day 1: archive alarm capture

LiveDO archives the previous UTC day shortly after 00:00 UTC. To measure its CPU, capture the query Worker's live log **from the evening of day 1 until 01:30 UTC** on a machine that stays awake (a laptop with sleep disabled: macOS `caffeinate -i` in front of the command, or any always-on box with the repo and `wrangler login`):

```sh
mkdir -p scripts/load/results
pnpm exec wrangler tail pulse-query-preview --format json >> scripts/load/results/<day 1>-alarm-tail.jsonl
```

Pass the full Worker name and **no** `--env` / `-c` (with `--env preview` wrangler appends `-preview` again and tails a Worker that doesn't exist). If the tail drops, start it again; `>>` appends. Stop it with Ctrl-C after 01:30 UTC.

If the capture is missed, the archive still happens; only the CPU row of section 5 stays "Not measured" for that run (note it and move on, or repeat the run another day).

### 3.4 Day 2, after 01:30 UTC: archive checks

```sh
pnpm --filter @analytics/scripts alarm-cpu -- --tail "$PWD/scripts/load/results/<day 1>-alarm-tail.jsonl" --day <day 1>
pnpm --filter @analytics/scripts verify-archive -- --dt <day 1> --run-id <loadRunId> --results "$PWD/scripts/load/results/<results file>.json"
```

Run these from the repo root: `pnpm --filter` runs the script inside `scripts/`, so file paths are given absolute (`$PWD/…`).

`--day` / `--dt` are the run's UTC day (`YYYY-MM-DD`). `alarm-cpu` sums the CPU of the archive runs for the load project and that day. `verify-archive` reads the Parquet archive in R2 with DuckDB and compares event counts with the results file: they must be equal (no data loss).

### 3.5 Filling in this doc

Paste each run's results summary, `cf-metrics`, `alarm-cpu` and `verify-archive` output into section 4, then fill the section 5 table. Per-day numbers come from run A only (1 h x 24); run B is for CPU p99 under burst and the error checks. A row passes when the extrapolated value is under its limit; for collector CPU p99 the limit is the Free 10 ms per request.

## 4. Load results (run A done; run B skipped)

Results JSON summary, `cf-metrics` output, `alarm-cpu` output and `verify-archive` output for each run go here (section 3.5).

- **Run A, attempt 1 (2026-12-11): load and archive checks done; `cf-metrics` pending.** Preview at `3317334`, target `https://ingest-preview.zeep.ooo`, `load_run_id` `load_20261211_5311f03b`, results file `scripts/load/results/2026-12-11T17-37-14.595Z.json` (git-ignored, on the owner's machine).

  | Field | Value |
  | --- | --- |
  | Window (UTC) | 2026-12-11 17:37:14 to 18:37:14 (60 min, not interrupted) |
  | Config | 1.157 events/s, batch size 20, no burst, seed `3613746204` |
  | Events generated | 4,264 |
  | Batches sent / requests sent | 325 / 329 (the 2% deliberate resends) |
  | Responses | `200`: 329; no `429`, `503` or other errors |
  | `acceptedNew` / `acceptedDuplicate` | 4,264 / 54 |
  | Rejected events, unacked events | 0, 0 |
  | Client latency p50 / p95 / p99 | 643 / 844 / 1,182 ms (from the owner's network to Cloudflare, includes TLS and the durable R2 write) |

  Every generated event was accepted once, and no request returned an error.

  **Archive alarm** (`alarm-cpu --day 2026-12-11`, from the `wrangler tail` capture of 2026-12-11 evening to 01:35 UTC): one `day_done` run for the load project at 2026-12-12 00:05:01 UTC, no follow-up parts.

  ```json
  { "cpuTimeMs": 476, "source": "tail", "archive_cpu_ms": 1857, "archive_rows": 4264,
    "archive_bytes": 233298, "archive_sql_rows_written": 708 }
  ```

  Cloudflare's CPU time (476 ms) is lower than the isolate-visible `archive_cpu_ms` (1,857 ms, which includes time waiting on R2 and SQLite). The same night archived the e2e project's 521 rows in a separate invocation, not counted here.

  **Data loss** (`verify-archive --dt 2026-12-11 --run-id load_20261211_5311f03b`): pass.

  ```json
  { "parquetFiles": 1, "rowsWithRunId": 4264, "distinctMessageIds": 4264, "manifestEvents": 4264,
    "acceptedNew": 4264, "unackedEvents": 0, "pass": true, "interrupted": false }
  ```

  **Cloudflare metrics** (`cf-metrics --from 2026-12-11T17:37:14Z --to 2026-12-11T18:37:14Z --ae-new-events 4264`, run 2026-12-18 with a new Account Analytics: Read token; the first token in `.env` was invalid):

  ```json
  { "collector": { "requests": 345, "errors": 0, "byStatus": { "success": 345 }, "cpuTimeP50Ms": 11.99, "cpuTimeP99Ms": 68.332 },
    "query": { "requests": 3, "errors": 0, "cpuTimeP50Ms": 8.577, "cpuTimeP99Ms": 17.959 },
    "durableObjectInvocations": { "requests": 330, "errors": 0, "wallTimeP99Us": 294168 },
    "durableObjectPeriodic": { "namespaceFilter": "", "activeTimeMicros": 55412712, "gbSeconds": 6.926589,
      "cpuTimeMicros": 1000363, "sqliteRowsRead": 5560, "sqliteRowsWritten": 7312 },
    "durableObjectStorage": { "maxStoredBytes": 0 },
    "r2": { "classA": 329, "classB": 12, "byAction": { "HeadBucket": 12, "PutObject": 329 } },
    "analyticsEngine": { "newEventsFromLoadResults": 4264, "points": 4267 } }
  ```

  Notes: the collector saw 345 requests against the 329 the script sent; the other 16 are health checks and other traffic in the window. The DO numbers are not filtered by namespace (`CF_DO_NAMESPACE_ID` empty), so they cover every Durable Object in the account for that hour; nothing else was under load then. `maxStoredBytes: 0` looks like a query that returned no rows, not a real size; DO storage is not in the budget table.

## 5. Measured vs budget

Limits are the values currently in doc 00 section 8 (T04 confirmed DO duration 13K GB-s/day, D1 and others). Per-day numbers come from run A only (1 h x 24); run B is used for CPU p99 and error checks.

| Resource | Doc 00 section 8 limit | Measured in 1 h | Extrapolated to 24 h at 3M/mo | % of limit | Pass? |
|---|---|---|---|---|---|
| Collector CPU p99 per request, run A | 10 ms (accepted over, see 5.1) | p99 68.3 ms, p50 12.0 ms (345 requests) | n/a | 683 % | **Over, accepted** (0 errors; decision 2026-12-17, 5.1) |
| Collector CPU p99 per request, run B (burst) | 10 ms (accepted over, see 5.1) | skipped | n/a | n/a | Skipped (owner, 2026-12-18) |
| Collector errors (A: no status >= 500; B: only `503` retryable; no non-success invocations) | 0 | A: 0 errors, 345/345 invocations `success`, all 329 client responses `200`; B: skipped | n/a | n/a | A: Pass; B: Skipped |
| Worker requests/day (collector + query) | 100K | 345 + 3 = 348 | 8,352 | 8.4 % | Pass |
| DO requests/day | 100K | 330 | 7,920 | 7.9 % | Pass |
| DO duration/day | 13K GB-s | 6.93 GB-s (55.4 s active) | 166 GB-s | 1.3 % | Pass |
| DO SQLite rows written/day (run window x 24 + archive run) | 100K | 7,312 (about 22 per batch, 1.7 per event) + 708 for the archive run | 175,488 + 708 = 176,196 | 176 % | **Fail** in run A (doc 00 section 8 estimated about 35K/day at 3M/month). Fixed by PR #23 (one `live_10s` row per bucket, no `rollup_5m` writes): replaying run A's batches gives about 84K/day (84 %); not measured on Cloudflare since run B was skipped |
| AE data points (written = new accepted events, +-1 %) | 100K/day (ceiling, not pass/fail) | 4,267 points for 4,264 new events (+0.07 %) | 102,408 | 102 % | Pass (written = new events within 1 %); at the 3M/month design rate AE is at its ceiling, as doc 00 section 8 predicts |
| R2 Class A per month (not in doc 00's row set; added) | 1M/month | 329 `PutObject` | 236,880 (x 24 x 30) | 23.7 % | Pass |
| Archive alarm CPU, run A's day | DO CPU per invocation (doc 00 section 8; 30 s per request/alarm, no lower Free value found) | 476 ms, 1 invocation (`tail`); 708 SQLite rows written, 4,264 rows, 233 KB Parquet | as measured | 1.6 % | Pass |
| Archive alarm CPU, run B's day | same | skipped | n/a | n/a | Skipped |
| Data loss (`verify-archive`), A and B | equal | A: 4,264 distinct = 4,264 accepted = manifest 4,264; B: skipped | n/a | n/a | A: Pass; B: Skipped |
| Live latency, 5 pings (local Miniflare) | < 2000 ms | 63, 23, 20, 15, 8 ms (Clerk-free partial run, section 2) | n/a | n/a | Pass; the Playwright pipeline spec with Clerk also passed (57, 29, 22, 20, 22 ms and 63, 21, 21, 22, 22 ms, section 2) |

**Run B skipped (owner decision, 2026-12-18).** It was started at 01:49 UTC and stopped after a few minutes; its partial results are not used. Run A covers every per-day budget. What run B would have added: collector errors under a 10x burst, and the first Cloudflare measurement of rows written after PR #23.

### 5.1 Collector CPU: stay on Free, accept going over 10 ms (2026-12-17)

Run A's collector CPU (p50 12 ms, p99 68 ms) is over the Free plan's 10 ms per request, yet none of its 345 requests failed. To find where the time goes, a do-not-merge build on preview (PR #24, closed) let a request header skip steps. Median `wrangler tail` cpuTime, 15 warm 20-event batches per variant, 2026-12-18 UTC:

| Request | Median | p90 |
|---|---|---|
| Full batch | 8 ms | 12 ms |
| Sentry wrapper skipped | 8 | 10 |
| AE write skipped | 7 | 9 |
| R2 write skipped | 6 | 8 |
| LiveDO call skipped | 6 | 11 |
| All three writes skipped | 5 | 8 |
| Everything after the key check skipped | 3 | 4 |
| `/healthz` | 1 | 2 |

So a warm batch is about 1 ms runtime, 2 ms body/key/rate limits, 2 ms normalise + batch key + gzip and 3 ms for the three writes; Sentry costs about nothing. No one step can be cut to get under 10 ms. The 30 to 69 ms requests (run A's p99) are first requests on a fresh isolate, which at ~5.5 batches a minute is common.

**Decision:** v0 stays on Workers Free (ADR 0002) and accepts collector requests over 10 ms CPU. Cloudflare did not stop any of them, but that leeway is not documented, so the risk is that ingest starts failing with CPU-limit errors without warning. The collector CPU rows above pass while collector errors stay at 0; watch the collector's error count and `exceededCpu` outcomes (Workers Logs, Sentry). If they appear, move the collector to Workers Paid ($5/month, doc 00 section 8 item 1).

## 6. Follow-up tickets proposed

- **Run the preview load tests A and B and fill doc 10** (ops): everything in section 3; needs a Cloudflare account and the Clerk dev instance.
- **Run the Playwright pipeline spec and DuckDB CLI check once with real Clerk dev keys** (ops): confirms the DOM assertions (`live-tile`, `live-counter-value`) and replaces the node-api paste in section 2.
- **Confirm `cf-metrics.ts` GraphQL field names with introspection** (ops): the queries were written from the published dataset names without a token.
- **Preview smoke run of the e2e test through Cloudflare Access** (ops, out of scope for T32): the AE-backed trend tile and the < 2 s live target on real infrastructure.
- **Repeat the archive-alarm CPU measurement on a second load night** if the first night has only the `archive_cpu_ms` fallback (ops).
