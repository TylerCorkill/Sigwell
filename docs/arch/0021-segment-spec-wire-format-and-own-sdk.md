---
type: adr
project: "[[sigwell]]"
summary: "SDKs send Segment Spec events with a required client messageId to POST /v1/batch, and we ship our own lightweight TypeScript web SDK (8 KB gzipped budget) while Segment-compatible SDKs also work."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Segment Spec wire format with our own lightweight SDK

## Context
We need an event format and SDKs. Writing a new format would lock out existing tooling ([08](../08-stack-decisions.md) #15, [doc 07](../07-event-schema.md) §2).

## Decision
- The wire format is the **Segment Spec** (`track`, `page`, `screen`, `identify`, `group`, `alias`), plus a **required client `messageId`** that is treated as opaque. If an SDK omits it, the collector derives one from a content hash and flags it `message_id_derived`.
- Batches go to `POST /v1/batch`, at most 100 events and 1 MB, with at most 32 KB per event. The SDK flushes at 20 events or every 10 seconds.
- We ship **our own lightweight TypeScript web SDK** (`dist/pulse.iife.js`, 8 KB gzipped budget). Existing Segment-compatible SDKs can also point at the collector.
- Mobile SDKs (iOS and Android) are v2, as separate tickets (T49a, T49b).

## Alternatives considered
- The Segment Spec was settled during the architecture work, before the stack round (doc 08, "Already decided"). For the SDK itself, doc 08 records only the option chosen, which matched the recommendation. The other options offered in the stack decisions round aren't recorded.

## Consequences
- Existing Segment SDKs work as they are.
- The collector must accept every SDK version still in use ([[0033-readers-ignore-unknown-values]]).
- `messageId` drives dedupe and the batch key ([[0003-ack-after-r2-and-durable-object]]).
