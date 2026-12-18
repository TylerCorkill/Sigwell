---
type: adr
project: "[[sigwell]]"
summary: "The permanent archive is one zstd Parquet file per project per receive day at archive/project_id=<id>/dt=<day>/, written by the Durable Object's daily alarm; incoming/ and rejected/ stay NDJSON.gz."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Daily Parquet archive written by the Durable Object's alarm

## Context
The archive is kept forever, must be in an open format, and is what DuckDB reads in the browser. The first plan used daily NDJSON.gz files. DuckDB-WASM reads over HTTP range requests, so a columnar format means it downloads only the columns a query needs.

## Decision
- **Archive format is Parquet with zstd** ([08](../08-stack-decisions.md) #3): `archive/project_id=<id>/dt=YYYY-MM-DD/events*.parquet`, written by the Durable Object's daily alarm ([[0004-one-durable-object-per-project]]). Backfills go to `archive/_import/…`.
- `incoming/` (30 days) and `rejected/` (90 days) stay NDJSON.gz.
- **Column mapping** ([doc 07](../07-event-schema.md) §3):
  - Single-value fields and the four timestamps are typed columns.
  - `ingest` and `enriched` are STRUCTs.
  - `properties`, `traits`, `context` and `integrations` are JSON string columns, because customers choose their own keys.
  - Files are sorted by `(event, timestamp)`. The row schema version goes in the file's footer metadata.
- **A column's type is never changed in place,** because DuckDB's `union_by_name` can't reconcile two files that disagree on it.

## Alternatives considered
- **Daily NDJSON.gz.** No encoding CPU, but about 3× more storage, and DuckDB must download whole files.
- **Iceberg or R2 Data Catalog.** Deferred. The stored row maps onto it later (doc 07 §6).

## Consequences
- About 3× less R2 storage than NDJSON.gz, and DuckDB reads only the columns it needs. The archive proxy must pass `Range` headers through to R2.
- The alarm now decodes and encodes, which takes real CPU and memory. That is solved in [[0007-hyparquet-writer-with-20k-event-parts]].
- A frequently used property can be copied into its own column for speed, but the JSON string stays the source of truth.
