---
type: adr
project: "[[sigwell]]"
summary: "Event names are snake_case object_action in the past tense, names starting with $ are reserved for platform events, and display names and renames live in the D1 tracking plan, applied at query time."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Event naming conventions: snake_case names, reserved $ prefix, renames at query time

## Context
Event names are stable keys in years of stored data ([doc 07](../07-event-schema.md) §5).

## Decision
- Envelope keys are camelCase (as in Segment). Event names and property keys are snake_case, in the form `object_action`, past tense (`signed_up`, `plan_upgraded`).
- **Names starting with `$` are reserved** for platform events: `$page` and future auto-events. A client `track` with an unknown `$` name is rejected as `reserved_event_name`.
- **Historical rows are never renamed.** Display names and renames (for example `page_viewed` → `$page`) live in the tracking plan in D1 and are applied at query time.
- Ids are opaque prefixed strings (`prj_`, `key_`, `sess_`, …), and nothing parses meaning out of them.
- `revenue` is a number in major units and requires an ISO 4217 `currency`. It's for analytics only, never billing.

## Alternatives considered
- **Renaming events in stored rows.** Rejected: historical rows are never renamed.

## Consequences
- Stored data is stable. Renames are cheap, and can be undone.
- The mock catalog's `page_viewed` was renamed to `$page`.
