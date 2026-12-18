---
type: adr
project: "[[sigwell]]"
summary: "Geo is taken from request.cf at receipt and the raw IP is never stored (ingest.ip is always null), server events never get geo from the connecting IP, and consent_denied events are dropped and counted, never stored."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Capture geo at receipt, never store IPs, and drop consent-denied events

## Context
Storing IPs creates GDPR exposure, but geo can't be recomputed later without them. Server-side events arrive from datacenters. Users who decline tracking shouldn't have their data kept ([doc 07](../07-event-schema.md) §6 #3, #17, and §9 Q1 and Q4, answered by the user on 2026-12-08 with the doc's defaults).

## Decision
- Geo (country, region, city, ASN, EU) comes from `request.cf` at receipt and goes into `ingest.geo`.
- **`ingest.ip` is always `null`.** No truncated IP is kept either.
- Server-side events never take geo from the connecting IP; they're flagged `geo_unavailable`.
- **`consent_denied` events are dropped and counted, never stored,** not even in quarantine.
- No PII in `userId`, `anonymousId` or `properties`. Traits may hold it (archive only, deletable).

## Alternatives considered
- **Keeping a truncated IP** for bot detection by IP range. Declined.
- **Quarantining consent-denied events.** That would keep data the user declined to share.

## Consequences
- Less GDPR exposure, and nothing to delete for IPs.
- Bot detection can't use IP ranges.
- Server-side purchases aren't attributed to a datacenter's city.
