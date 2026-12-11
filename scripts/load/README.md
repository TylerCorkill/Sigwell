# Load test scripts (T32)

All of these target the **`preview`** deployment (Workers Logs are on there; `dev` has none). Free-plan limits are per account, so a run uses the same quota as production: run at a quiet time, at most one load run per UTC day.

Setup: `cp scripts/load/.env.example scripts/load/.env` and fill it in. Seed the `load` project into preview's D1 (idempotent; same write-key hash as the committed seed):

```sh
sed "s/__E2E_CLERK_USER_ID__/$E2E_CLERK_USER_ID/g" tests/e2e/setup/seed-dev.sql > .wrangler/e2e-seed.sql
pnpm exec wrangler d1 execute pulse-meta-preview --env preview --remote -c apps/query/wrangler.toml --file .wrangler/e2e-seed.sql
```

Deploy `pulse-collector-preview` and `pulse-query-preview` (hosts `LiveDO`) at the commit being measured and record its SHA in `docs/10-v0-load-test.md`.

| Script              | Command                                                                                                            | What                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `v0-load.ts`        | `pnpm --filter @analytics/scripts load -- --minutes 60`                                                            | Replays simulator-shaped traffic at 1.157 events/s (Poisson). `--burst-multiplier 10 --burst-minutes 5` adds a 10x burst in minutes 30-35 (run B). `--batch-size` (20), `--seed`, `--dry-run` (no network; prints batch count and the first body). Refuses to start outside 00:30-22:30 UTC (`--no-time-guard` only for a local smoke run). Ctrl-C flushes, writes results with `"interrupted": true`, exits 130. Writes `results/<ISO start>.json` (git-ignored). |
| `cf-metrics.ts`     | `pnpm --filter @analytics/scripts cf-metrics -- --from <ISO> --to <ISO> --ae-new-events <acceptedNew>`             | GraphQL Analytics API + AE SQL for the run window. Queries are in the file; field names are unconfirmed until the first real run (`--introspect <Type>`).                                                                                                                                                                                                                                                                                                          |
| `alarm-cpu.ts`      | `pnpm --filter @analytics/scripts alarm-cpu -- --tail results/<dt>-alarm-tail.jsonl --project <id> --day <dt>`     | Sums CPU of the archive alarm runs from a `wrangler tail --format json` capture.                                                                                                                                                                                                                                                                                                                                                                                   |
| `verify-archive.ts` | `pnpm --filter @analytics/scripts verify-archive -- --dt <day> --run-id <loadRunId> --results results/<file>.json` | Data-loss check against the Parquet archive (DuckDB over `r2://`). Run after 01:30 UTC the next day.                                                                                                                                                                                                                                                                                                                                                               |

Step-by-step instructions for a whole run (setup, the run, the overnight capture, the next-day checks) are in `docs/10-v0-load-test.md` section 3.

Archive alarm capture (pass the full Worker name and no `--env`: wrangler would append `-preview` again; evening of the load day, on a machine that stays awake; restart and append with `>>` if it drops; stop after 01:30 UTC):

```sh
pnpm exec wrangler tail pulse-query-preview --format json >> scripts/load/results/<dt>-alarm-tail.jsonl
```

Results JSON notes: `batchesSent` counts distinct batches; `requestsSent` counts every POST (retries and the 2 % identical resends included). A `duplicate: true` answer to a batch whose earlier attempt never got a 200 is counted in `acceptedNew` (and in `duplicateAfterLostAck`); only the deliberate resends go to `acceptedDuplicate`. The wire `identify` call has no `properties`, so for `$identify` rows `load_run_id` is in `traits`; `verify-archive.ts` counts both.

Tests: `pnpm --filter @analytics/scripts test` (traffic model, alarm-cpu parser, helpers).
