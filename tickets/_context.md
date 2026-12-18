# Ticket-writing context (shared by every ticket)

Project: **Pulse** — the analytics & tracking platform designed in `docs/`. Linear team: **Sigwell** (key `SIG`, formerly `XTT`; issue numbers unchanged). Linear projects: **Pulse analytics platform** (v0) and, from 2026-12-17, one project per area for v1/v2 (see `tickets/_linear-map.md` and each ticket's `Milestone:` line). From 2026-12-17 Linear is the source of truth: new tickets (T43a–d, T47b, T51, T52) exist only in Linear, and the files here are not kept in step.

## Sources of truth (read these, cite section numbers in tickets)

| Doc | Path |
|---|---|
| Build plan (current plan, Cloudflare-only, $0) | `docs/00-build-plan-cloudflare.md` |
| Auth (Clerk) | `docs/06-auth.md` |
| Event schema (wire / stored / derived) | `docs/07-event-schema.md` + `packages/spec/` |
| Stack decisions | `docs/08-stack-decisions.md` |
| Visualization catalog + renderer build order | `docs/09-visualizations.md` |
| Scale-out target (reference only, not built now) | `docs/02-architecture.md` |
| Dashboard prototype on mock data (throwaway, uPlot/ECharts) | `app/` (contract in `app/src/api/types.ts`) |

## Decisions made by the user on 2026-12-08 (bake these in; do not re-open)

1. **Scope:** tickets cover v0, v1 and v2 (doc 00 §7). One Linear milestone per phase.
2. **Schema source (07 §7.1 / 08 follow-up 2):** option (a). TypeBox definitions in `packages/spec/src/schema/*.ts` are the only source. A build step emits `packages/spec/schema/*.json` (checked in, CI diff check) and build-time validators via `TypeCompiler.Code` into `packages/spec/generated/validators/*.ts`. No `eval`/`new Function` at runtime.
3. **D1 access layer (08 #8):** **Kysely** with the D1 dialect (`kysely-d1`). Migrations are hand-written SQL files in `infra/migrations/` applied with `wrangler d1 migrations apply`. Kysely `Database` types live in a shared package and are kept in sync by hand (or generated with `kysely-codegen` against a local D1 — implementer's choice, document it).
4. **Doc 07 §9 open questions use the doc defaults:** `ingest.ip` is always `null` (no truncated IP); clock-skew correction is always applied; `consent_denied` events are dropped and counted, never stored; AE unique counts may double-count an anonymous→identified user on signup day in v0 (DuckDB is exact).
5. Already decided in 08: Cloudflare Free plan, Workers Analytics Engine, Parquet archive written by the DO alarm, DuckDB-WASM in the browser, TypeScript collector, plain `fetch` handlers + `packages/http`, TypeBox, React + Vite SPA on Pages, own Rust→WASM chart renderer (WebGPU + WebGL2 fallback), Tailwind + React Aria Components, TanStack Router + Query, Clerk Hobby (GitHub + Google), own TS SDK, hibernating WebSockets, pnpm + Turborepo, Vitest + `@cloudflare/vitest-pool-workers` + Playwright + `cargo test`/`wasm-bindgen-test`, GitHub Actions + wrangler, Workers Logs + Sentry free.

## Placeholders

- Hostnames in the docs are placeholders: `app.example.com` (dashboard + `/api/*`), `ingest.example.com` (collector), `clerk.example.com` (Clerk Frontend API). Tickets keep these names and say "replace with the real domain in `infra/wrangler.toml` vars" — the real domain is configured once, in the infra ticket.
- The repo is **not yet a git repo**. The monorepo scaffold ticket runs `git init` and creates the GitHub repo; until then paths are relative to `/Users/tyler/code/analytics`.

## Artifacts (link these in tickets where they help)

| Artifact | URL | Use for |
|---|---|---|
| Analytics Platform Architecture (diagram) | https://claude.ai/artifact/WbMSHcoJnXZ5mbbdnfdhj4 | Any backend / pipeline ticket |
| Pulse Dashboard Design Mocks (design canvas, 13 artboards) | https://claude.ai/artifact/5j1NYJgYrAX3NzqiHQDC2c | Every dashboard / chart ticket. Artboards by title: Overview, Sidebar (component), Live events, Insights, Funnels, Retention & lifecycle, Paths, Distributions, Events & tracking plan, Pipeline health, Members & keys, Chart kit, Chart catalog |
| Pulse v0 Simulator | https://claude.ai/artifact/SioDCcMPhRcyB1uJdTMzmX | Load test / end-to-end ticket, SDK ticket |
| Local architecture diagram file | `docs/diagrams/architecture.html` | Same as the architecture artifact |

Artifacts are private to the user until shared; say "(private to the owner until shared)" once in the project description, not in every ticket.

## Ticket format (every ticket file uses this)

```
# <ID> — <Title>

Milestone: v0 | v1 | v2
Area: infra | spec | collector | live-do | query | auth | sdk | charts | dashboard | ops
Blocked by: <IDs or "none">
Artifacts: <links>

## Why
## What to build
## Where (files / folders)
## Acceptance criteria   (checkbox list, testable)
## How to test
## Out of scope
## Open questions        (only NEEDS USER items that the user has not answered; otherwise "None")
## References            (doc sections)
```

Keep tickets implementable by a junior engineer with no one to ask. Concrete file paths, field names, status codes, limits, examples.

## Cross-ticket conventions settled during review (all workers follow these)

- **D1 timestamps are INTEGER epoch milliseconds** everywhere (`created_at`, `updated_at`, `revoked_at`, `expires_at`, `deleted_at`, `used_at` …). Never TEXT. (T07, XTT-32)
- **T07 creates only the v0 tables:** `projects`, `members`, `api_keys`, `user_cache`. Each later table is created by a migration in the ticket that owns it: `tracking_plans` → T40, `promoted_properties` → T41, `invites` + `audit_log` → T43, `deletion_requests` → T44, `dashboards` + `saved_queries` → T45. Migrations are numbered files in `infra/migrations/` (see T07 for the numbering script).
- **`api_keys.display_key`** holds the plaintext only for write keys (`wk_live_…`, public by design, always shown in the UI). Server keys and PATs have `display_key` NULL and are shown once. API responses use `PUBLIC_PROJECT_COLUMNS` so the per-project HMAC secret is never returned.
- **Shared helpers live in `@analytics/db`:** `sha256Hex`, `newId(prefix)` (ULID-based prefixed ids), `randomHex`, `randomBase62`, `createDb(env.DB)`.
- **`packages/http` (T06) error texts:** 404 `no route`, 405 `use <METHOD>`; CORS headers are present on every response incl. errors; `X-Request-Id` always set.
- **Wrangler config is per Worker** (T03, XTT-11): `apps/collector/wrangler.toml` and `apps/query/wrangler.toml`, not a single `infra/wrangler.toml`. The real domain lives in those two files plus `infra/README.md`. Dev resources use `-dev` names (e.g. `pulse-query-dev`).
- **`packages/obs` (`@analytics/obs`)** (T08) holds the structured logger and Sentry helpers for Workers; `@analytics/obs/scrub` is the browser-safe scrub entry. The dashboard calls `initSentry()` and `reportChartsPanics(setPanicReporter)` from `apps/dashboard/src/observability.ts` (T27 wires them in).
- CI lives in one `.github/workflows/ci.yml` (T02, XTT-23); tickets that add CI steps add a job/step there. Smoke checks go in `scripts/smoke.sh`.
