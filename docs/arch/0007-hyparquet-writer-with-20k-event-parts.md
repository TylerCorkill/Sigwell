---
type: adr
project: "[[sigwell]]"
summary: "The archive alarm encodes Parquet with pure-JS hyparquet-writer 0.18.6 and node:zlib zstd, splitting a day into events-NNN.parquet parts of at most 20,000 events to stay within the Durable Object's 128 MB memory."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Write Parquet with hyparquet-writer, in parts of at most 20,000 events

## Context
[[0006-parquet-archive-written-by-do-alarm]] needs a Parquet encoder that runs inside a Durable Object: no `eval`, and a Worker bundle no larger than 3 MB gzipped. The T16 spike (`apps/query/src/live/archive/WRITER.md`) measured CPU at about 20–40 µs per row, so CPU was not the limit. Memory was: an isolate has 128 MB, and encoding peaks at about 4 MB per 1,000 rows.

## Decision
- **Encoder:** `hyparquet-writer` 0.18.6 (pure JS, MIT), with zstd from `node:zlib` under `nodejs_compat`. If `node:zlib` zstd doesn't work on the deployed runtime, a WASM zstd is a one-line swap.
- **Part size:** at most **20,000 events per file** (`PART_MAX_EVENTS`), in row groups of 10,000. A larger day is written as `events-001.parquet`, `events-002.parquet` and so on, across follow-up alarm runs.
- **Late batches** for a day that's already archived are written as a new part. Only that day's manifest is rewritten.
- **Retries:** a failed run backs off from 1 minute, doubling to at most 1 hour. Six failures in a row also log `archive_stuck`.

## Alternatives considered
- **`parquet-wasm`.** Not tried: the ticket said to stop at `hyparquet-writer` if it met every requirement, and it did.
- **One file per day.** Doc 00's original layout. It would run out of memory on busy days.

## Consequences
- DuckDB reads each day as a glob of parts.
- The CPU and memory numbers were measured locally on repetitive sample data. They still need confirming on a deployed Durable Object ([doc 10](../10-v0-load-test.md)).
- The writer's name and version are recorded in each file's footer, and a test checks them against `package.json`.
