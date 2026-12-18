---
type: adr
project: "[[sigwell]]"
summary: "Workers use plain fetch handlers with a small in-house router and auth/CORS/rate-limit middleware in packages/http, instead of an HTTP framework."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Plain fetch handlers with our own small HTTP package

## Context
Hono was the recommended Worker HTTP layer ([08](../08-stack-decisions.md) #6). The collector runs on a tight CPU budget, and the API surface is small.

## Decision
- Use **plain `fetch` handlers**. We write a small router plus auth, CORS and rate-limit middleware ourselves in `packages/http` (about 150 lines).
- Shared behaviour: 404 `no route`, 405 `use <METHOD>`, CORS headers on every response including errors, and `X-Request-Id` always set (`tickets/_context.md`).

## Alternatives considered
- **Hono** (recommended in doc 08). Not chosen, in favour of having no framework dependency and the lowest CPU overhead.

## Consequences
- No framework dependency, and the lowest CPU overhead.
- We own the routing, middleware and their tests.
- Clerk's `authenticateRequest` plugs in directly, without a framework adapter.
