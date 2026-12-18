---
type: adr
project: "[[sigwell]]"
summary: "The dashboard uses TanStack Router, with shareable filters in typed search params, and TanStack Query, whose caching and request dedupe save Analytics Engine's 10K reads a day."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# TanStack Router and TanStack Query for routing and data fetching

## Context
Analytics Engine allows 10K reads a day on the free plan ([08](../08-stack-decisions.md) #12). Dashboard filters should be shareable as links.

## Decision
Use **TanStack Router**, with filters in typed search params, and **TanStack Query** for caching and deduplicating requests. The query Worker also caches Analytics Engine answers for 60 seconds.

## Alternatives considered
- Doc 08 records only the option chosen, which matched the recommendation. The other options offered in the stack decisions round aren't recorded.

## Consequences
- Fewer Analytics Engine reads.
- Links reproduce exact dashboard views.
