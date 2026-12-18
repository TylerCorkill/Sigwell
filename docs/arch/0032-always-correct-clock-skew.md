---
type: adr
project: "[[sigwell]]"
summary: "Every event's timestamp is corrected as originalTimestamp + (receivedAt − sentAt), clamped to receivedAt + 1 h, with the original kept, rather than correcting only above a threshold."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Always correct client clock skew

## Context
Client clocks are wrong. Segment always corrects them. An alternative was to correct only when the difference is more than 5 seconds ([doc 07](../07-event-schema.md) §3 "Time", §9 Q2, answered by the user on 2026-12-08 with the doc's default).

## Decision
- `timestamp = originalTimestamp + (receivedAt − sentAt)`, clamped to `receivedAt + 1 h`. All event-time queries use it.
- `originalTimestamp`, `sentAt` and `ingest.skewMs` are kept, so the correction can be redone.

## Alternatives considered
- **Correct only when `|receivedAt − sentAt| > 5 s`.** Avoids showing network latency as tens of milliseconds of "skew", but adds a rule.

## Consequences
- Simple, and matches Segment.
- Network latency shows up as small corrections on every event.
