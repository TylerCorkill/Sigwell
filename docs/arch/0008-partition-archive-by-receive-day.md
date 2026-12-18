---
type: adr
project: "[[sigwell]]"
summary: "Archive files are partitioned by the day the server received events, not the day they happened, and a per-day _manifest.json lists which event days each file holds so late events are never missed."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Partition the archive by receive day, with a per-day manifest

## Context
Mobile devices can send events days late. Partitioning by event day would mean rewriting closed files whenever a late event arrives. Partitioning by receive day without an index would make funnels miss those late events.

## Decision
- Partition `incoming/`, `archive/` and `rejected/` by **receive day** (`receivedAt`) ([doc 07](../07-event-schema.md) §3, §6 #8).
- The alarm writes `archive/…/dt=<day>/_manifest.json` with the event days each file contains, so a query for event day X also reads the later receive days that hold X.
- `/v1/batch` accepts event times within `[receivedAt − 31 days, receivedAt + 1 h]`. Older events are quarantined as `timestamp_out_of_range` and belong on `/v1/import`. Events more than 24 hours late are flagged `late_arrival`.

## Alternatives considered
- **Event-day partitioning.** Closed files would be rewritten whenever late events arrive.
- **Relying on Parquet min/max statistics.** They give a time range per file, but not how many events fall on each day.

## Consequences
- A finished day is never rewritten; a late batch becomes a new part ([[0007-hyparquet-writer-with-20k-event-parts]]).
- Queries read one small JSON file per day to plan which files to scan.
