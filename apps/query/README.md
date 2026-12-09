# @analytics/query

Worker: query API, archive proxy, also hosts the LiveDO class

Filled in by: the query and live-DO tickets.

## Archive alarm (T16)

`LiveDO.alarm()` runs once a day at 00:05 UTC (plus short follow-ups while work remains): it turns each
past receive day's `batches` into zstd Parquet + `_manifest.json` under `archive/project_id=<id>/dt=<day>/`
in `EVENTS_BUCKET`, then deletes the rows. Code in `src/live/archive/` (`alarm.ts` the run, `encode.ts` the
writer, `columns.ts` the column mapping, `WRITER.md` the writer spike). Tests: `pnpm test` (workers pool) and
`pnpm test:node` (DuckDB reads the files; `BENCH=1` also runs the encode benchmarks). Non-production RPCs
`debugSeedDay` / `debugRunAlarm` seed and run it by hand; `scripts/verify-archive.sh` checks a downloaded file.
