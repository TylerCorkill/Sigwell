---
type: adr
project: "[[sigwell]]"
summary: "Every event carries context.groups keyed by group type, a client-generated session id and a sampling rate (1 today), because none of them can be added to historical events later."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Record groups, session id and sampling rate on every event

## Context
These three fields can't be added to past events afterwards. The sample product is B2B, so account-level questions will come up. If each query engine split sessions by its own idle rule, they would give different answers. And if SDKs started sampling later without a recorded rate, every existing count would be wrong ([doc 07](../07-event-schema.md) §6 #10–12).

## Decision
- `context.groups` is keyed by group type, and `group` calls carry `groupType`. This goes beyond Segment's single implicit `groupId`.
- The client generates a session id, which is copied into `enriched.sessionId`.
- `context.sampling.rate` (default 1) becomes `enriched.sampleRate`, and the Analytics Engine count weight `double4 = n / sampleRate`.

## Alternatives considered
- **Plain Segment `groupId`.** It can't represent a company and a workspace at once.
- **Server-side sessionization.** Each query engine would split sessions differently.

## Consequences
- Group analytics, consistent sessions, and SDK sampling all work later without a migration.
- A few more fields on each event.
