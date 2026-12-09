# T04 spike code

Reference code only; nobody imports it. Not part of the pnpm workspace (each folder has its own `package.json`, installed with `npm`).

Run state (see `docs/10-free-tier-verification.md`, Method):

| Folder                                                                         | State                                                                                     |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| `clerk-backend/`                                                               | Run locally (`wrangler dev --local`): passes without `nodejs_compat`. Deploy still to do. |
| `ratelimit/`                                                                   | Run locally (miniflare): calls 11-15 fail. Free-plan deploy still to do.                  |
| `cpu-collector/`, `parquet-do/`, `ae-sampling/`, `do-billing/`, `pages-route/` | **Not written or run**: they need a Cloudflare account. Steps below.                      |

Run `wrangler` with `--config spikes/t04/<dir>/wrangler.toml` or from inside the folder (the repo root is detected as a workspace). Name every Cloudflare resource `spike-t04-*` and delete it afterwards.

## Steps for the experiments that need an account

- **A1 `ae-sampling/`**: Worker writing one `writeDataPoint` per request with `index1 = "spike"` (dataset `spike_t04`); script drives 20,000 points in ~10 min, 20 per batch. Query `SELECT _sample_interval, count() FROM spike_t04 GROUP BY _sample_interval` and `SUM(_sample_interval)`. Pass: weighted sum within 2% of 20,000. Do not run twice in one day (100K writes/day account limit).
- **A2 `do-billing/`**: DO with a hibernatable WebSocket, 1,000 messages from a Node client, 100 alarms; next day read DO usage (dashboard or GraphQL `durableObjectsInvocationsAdaptiveGroups`).
- **A3 `cpu-collector/`**: Worker doing `JSON.parse` of a 20-event batch (repeat `packages/spec/examples/wire/01-web-batch.json`), TypeBox `Value.Check` and a `TypeCompiler.Code` validator generated at build time (no `eval`), a UA parser, gzip via `CompressionStream`, SHA-256. Deployed only; 200 sequential requests, first 10 as warm-up; CPU from Workers Logs `$workers.cpuTimeMs`. Pass: p99 < 7 ms. Alternatively import the validators from `@analytics/spec` (T05).
- **A4 `parquet-do/`**: DO alarm encoding 100,000 synthetic stored rows (`packages/spec/examples/stored/*.json`) with `parquet-wasm` (zstd), then `hyparquet-writer`; `put` to R2 `spike-t04-bucket`; read back with DuckDB. On CPU failure retry with 25,000 and 4,200 rows.
- **C3 `pages-route/`**: Pages project `spike-t04-pages` on `spike-t04.<domain>` plus Worker `spike-t04-route` on `spike-t04.<domain>/api/*`. Pass: `/api/x` returns the Worker JSON and `/` the Pages HTML.
