---
type: adr
project: "[[sigwell]]"
summary: "Events exist as wire, stored and derived shapes, each versioned separately; a stored row keeps the client event verbatim plus an immutable ingest block and a recomputable, versioned enriched block."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Three versioned event layers; the stored row is the source of truth

## Context
Analytics data lives for years. A bug in user-agent parsing or bot detection must not get baked into history, and the shape of a row will change over time ([doc 07](../07-event-schema.md) §1, §3, §6 #1–2).

## Decision
- **Three layers:**
  - **Wire:** what SDKs send.
  - **Stored:** one archive row, and the source of truth.
  - **Derived:** everything rebuilt from stored rows (Analytics Engine points, live frames, rollups).
- **A stored row has three blocks:**
  - The client event, verbatim (with `context.ip` removed).
  - `ingest`: facts only knowable at receipt (receive time, geo, write key, skew). Never edited.
  - `enriched`: anything recomputable (user-agent parse, page, campaign, session, groups, sample rate, tracking-plan check), with its own `version`.
- **`schemaVersion` on every row,** with `upcast()` on read. Old rows are never rewritten.

## Alternatives considered
- **Storing only the parsed form.** Parsing bugs could never be fixed for old data.
- **One version for the whole row.** Every enrichment improvement would then be a breaking change.

## Consequences
- A replay can regenerate `enriched` and leave everything else untouched.
- Rows are a little larger.
- The rules in doc 07 §7 say which changes can just ship and which need a version bump.
