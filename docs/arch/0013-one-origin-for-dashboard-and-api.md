---
type: adr
project: "[[sigwell]]"
summary: "The dashboard and /api/* share app.example.com so the session cookie is first-party with no CORS, the collector lives on ingest.example.com and never sees the cookie, and Cloudflare Access guards only previews."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Serve the dashboard and API from one origin, and the collector from another

## Context
Session cookies across origins need CORS and cross-site cookie settings. The collector is public and should never see dashboard credentials. The plan before auth had put Cloudflare Access in front of the dashboard.

## Decision
- `app.example.com` serves both the dashboard (Pages) and `/api/*` (the query Worker). Clerk's `__session` cookie is first-party and needs no CORS ([doc 06](../06-auth.md) §1).
- `ingest.example.com` serves the collector. It is public and never reads the session cookie.
- **Cloudflare Access is removed from in front of the dashboard,** because it would mean signing in twice. It's kept, optionally, for preview deployments, with a bypass for `/api/webhooks/clerk`.
- CSRF protection: `SameSite=Lax` cookies, plus an `Origin` check on non-GET requests and Clerk's `authorizedParties`.

## Alternatives considered
- **Separate dashboard and API hosts.** Needs CORS and cross-site cookies.
- **Cloudflare Access in front of the dashboard.** Two sign-ins, and it would get in the way of passkeys later.

## Consequences
- Hostnames in the docs are placeholders (`example.com`). The real domain is set once, in each Worker's `wrangler.toml` ([[0036-one-wrangler-config-per-worker]]).
- If Access is turned on for previews, the Clerk webhook needs a bypass rule ([doc 11](../11-setup-guide.md) Part 8).
