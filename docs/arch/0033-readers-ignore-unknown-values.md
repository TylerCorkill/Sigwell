---
type: adr
project: "[[sigwell]]"
summary: "Every enum (event types, flags, reject and error codes, live message types) is open on read, so readers must have a default case, and each live WebSocket frame carries its own version v."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Readers ignore unknown values; the live protocol is versioned per frame

## Context
Dashboard tabs stay open for days across deploys, and SDK versions stay in use for years. Adding a new event type such as `$exception`, a new flag or a new live message would crash older readers ([doc 07](../07-event-schema.md) §6 #14, #19).

## Decision
- **Open enums on read:** every switch over `type`, flags, reject and error codes, or live message types has a `default:` case.
- **Live frames carry `v`.** Clients ignore message types they don't know.
- The collector quarantines an unknown call `type` as `unsupported_type` until the schema adds it, so nothing is lost.
- Response codes: only new codes are added; old codes never get new meanings.

## Alternatives considered
- **Closed enums.** Every addition would need a coordinated release.

## Consequences
- Additive changes can ship without coordinating releases ([doc 07](../07-event-schema.md) §7).
- Readers have to be written defensively, with a `default:` everywhere.
