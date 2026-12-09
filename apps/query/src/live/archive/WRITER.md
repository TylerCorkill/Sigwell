# Parquet writer spike (T16)

Decision: **`hyparquet-writer` 0.18.6** (pure JS, MIT) + native zstd from `node:zlib` (`zstdCompressSync`,
available under `nodejs_compat`, which `apps/query/wrangler.toml` already sets). `parquet-wasm` was not
tried: the ticket says to stop at `hyparquet-writer` if it meets every row, and it does, with the one
caveat in row 1. No account was available, so everything below was measured **locally**; the deployed
checks are listed at the end.

## Requirement table

| Requirement                                      | Result                                                                                                                                                                                                                                                                                                                                                      | Evidence                                                                                                                                                                                                                                                      |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runs in a Worker/DO (no Node APIs, no `eval`)    | **Pass, with a caveat.** The library is pure JS with no `eval`. It has no zstd of its own (only SNAPPY), so zstd comes from `node:zlib`, which is a Node API behind `nodejs_compat`. A WASM zstd (e.g. `@bokuweb/zstd-wasm`) is a one-line swap in `encode.ts` (`compressors: { ZSTD }`) if `node:zlib` zstd turns out not to work on the deployed runtime. | Ran in workerd 1.20260815 (vitest-pool-workers) and `wrangler dev --local`                                                                                                                                                                                    |
| zstd compression                                 | **Pass**                                                                                                                                                                                                                                                                                                                                                    | DuckDB `parquet_metadata`: every column chunk `ZSTD` (`test-node/archive-duckdb.test.ts`)                                                                                                                                                                     |
| Nested STRUCT, LIST of strings, nullable columns | **Pass**                                                                                                                                                                                                                                                                                                                                                    | `ingest`/`enriched` read back as `STRUCT(...)`, `ingest.flags` as `VARCHAR[]`, null `ingest.geo.asn` round-trips (same test)                                                                                                                                  |
| `TIMESTAMP(MILLIS, isAdjustedToUTC=true)`        | **Pass**                                                                                                                                                                                                                                                                                                                                                    | DuckDB `DESCRIBE`: `TIMESTAMP WITH TIME ZONE` (explicit `logical_type` in the schema)                                                                                                                                                                         |
| File key-value metadata                          | **Pass**                                                                                                                                                                                                                                                                                                                                                    | `parquet_kv_metadata`: `row_schema_version=1`, `enrichment_version=1`, `writer=pulse-live-do hyparquet-writer@0.18.6`                                                                                                                                         |
| Row-group size and min/max stats on `timestamp`  | **Pass**                                                                                                                                                                                                                                                                                                                                                    | `rowGroupSize` honoured (test with 2-row groups -> 3 groups of 2); `stats_min_value`/`stats_max_value` set                                                                                                                                                    |
| Worker bundle <= 3 MB gzipped                    | **Pass**                                                                                                                                                                                                                                                                                                                                                    | `wrangler deploy --dry-run --outdir dist --env preview`: **Total Upload 357.13 KiB / gzip 73.92 KiB** for the whole query Worker (it was a few KiB before; the writer, its `hyparquet` dependency and the example JSON used by the debug seeder are the rest) |

Limits used (Cloudflare docs, read 2026-12-08, same as T04's table A4/A9): DO CPU per invocation 30 s
(no separate lower Free value is documented), Workers Free script size 3 MB gzipped, DO SQLite row/BLOB
2 MB. "2x headroom" = at most 15 s CPU per alarm run.

## Measurements (local, 2026-12-08, Node 26 / V8 and local workerd)

Rows are `packages/spec/examples/stored/*.json` cycled with fresh `messageId`s and timestamps (about 1.5 KB
of NDJSON per row). **Caveat:** only 7 distinct row shapes repeat, so the Parquet sizes are far smaller than
real data will be (dictionary + zstd find almost everything), and zstd CPU on high-entropy data can be higher.
Treat the CPU numbers as a lower bound and the 15 s budget as still to be proven on a deployed DO.

Encode only (`PartBuilder.finish()`: sort + Parquet write + zstd), Node, best of 3
(`BENCH=1 pnpm --filter @analytics/query test:node`):

| Rows    | Encode | Parquet size | NDJSON size | NDJSON gzip |
| ------- | ------ | ------------ | ----------- | ----------- |
| 10,000  | 0.18 s | 259 KB       | 14.9 MB     | 0.50 MB     |
| 50,000  | 0.92 s | 1.24 MB      | 74.6 MB     | 2.47 MB     |
| 100,000 | 1.87 s | 2.46 MB      | 149.3 MB    | 4.91 MB     |

In local workerd (`wrangler dev --local -c spike/wrangler.toml`, wall time from `curl`, request includes
generating, stringifying, parsing and converting the rows; the "skip" column stops before the encode):

| Rows    | Request, no encode | Request, with encode | Encode (difference) |
| ------- | ------------------ | -------------------- | ------------------- |
| 10,000  | 0.33 s             | 0.47 s               | about 0.14 s        |
| 20,000  | 0.63 s             | 0.80 s               | about 0.17 s        |
| 50,000  | 1.60 s             | 2.1-2.3 s            | about 0.6 s         |
| 100,000 | 3.8 s              | 4.3-5.1 s            | about 0.9 s         |

So CPU is roughly **20-40 microseconds per row end to end** and the 30 s DO limit would only matter above
about 500K rows per run. CPU is not what limits the part size.

**Memory is.** A DO isolate has 128 MB. The builder converts each row as it is decoded (so only one batch of
raw JSON is alive), but the converted rows plus the column arrays are still about 1.2 MB per 1,000 rows held
and about 4 MB per 1,000 rows at the peak inside `finish()` (Node heap deltas; see
`test-node/mem-bench.test.ts`):

| Rows in part | Held by builder  | Peak during finish |
| ------------ | ---------------- | ------------------ |
| 10,000       | 12 MB            | 40 MB              |
| 25,000       | 31 MB            | 69 MB              |
| 50,000       | noisy, 70-135 MB | 158 MB             |

`PART_MAX_EVENTS` is therefore **20,000** (peak about 55 MB in Node, leaving room for the runtime and for
V8 differences in workerd), not the ticket's 50,000. 100K events a day is 5 parts, one per alarm run, 5 s
apart; a normal day under 20,000 events is still the single `events.parquet`.

## Needs account (deployed Free plan)

Not done, none of it can be faked locally:

1. On a deployed **preview** DO: `debugSeedDay({ day, events: 100000 })`, then `debugRunAlarm()` until
   `done`. Record per run: `cpuTime` of the alarm invocation (`wrangler tail --env preview --format json`
   / Workers Logs) next to the `archive_run` line (`archive_cpu_ms` is the isolate-visible elapsed time,
   which misses pure-CPU time), and wall time. Expect well under 15 s per run; if not, lower
   `PART_MAX_EVENTS`.
2. Confirm `node:zlib` `zstdCompressSync` works on the deployed runtime (it works in local workerd). If it
   does not, swap in a WASM zstd compressor (see row 1).
3. Confirm the DO memory headroom: an alarm run of a full 20,000-event part must not hit the 128 MB limit
   (look for "exceeded memory" in Workers Logs).
4. Confirm the Free-plan DO CPU limit for an alarm invocation (T04 A4 is still open).
5. Download one file (`wrangler r2 object get ...`) and run `scripts/verify-archive.sh`.
