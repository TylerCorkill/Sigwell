# 08 — Tech Stack Decisions

> Status: **decided**, 8 December 2026 (one item still open). One row per choice, with the option chosen and what it means for cost and for the other docs. Costs are monthly at the doc 00 volume (≤ 3M events/month).

## Already decided before this round (docs 00 and 06)

| Area | Decision |
|---|---|
| Hosting | Cloudflare only (Workers, R2, Durable Objects, D1, Pages) |
| Event schema | Segment Spec + client `messageId` ([07 — Event Schema](./07-event-schema.md): JSON Schema is the source of truth) |
| Durable write | R2 object per batch + Durable Object SQLite before the `200` |
| Metadata store | D1 |
| Sign-in methods | OAuth now. Passkeys deferred (see #13) |
| Language | TypeScript for Workers, dashboard and SDK. Rust for the chart renderer (#10) |

## Decisions

| # | Area | Choice | Decision | Recommended? | Cost impact | Consequences |
|---|---|---|---|---|---|---|
| 1 | Platform | Cloudflare plan | **Free**, upgrade at the ceiling | ✅ | $0 (Workers Paid is $5/mo when needed) | Hitting a limit returns errors, never a bill. Ceiling ~3M events/mo |
| 2 | Data | Interactive query store | **Workers Analytics Engine** | ✅ | $0 | 3-month retention, may sample, no joins. Exact and older answers come from DuckDB |
| 3 | Data | Archive format | **Parquet, written by the Durable Object's daily alarm** | ✅ | $0. ~3× less R2 storage than NDJSON.gz | `incoming/` stays NDJSON.gz (30 days). The alarm now decodes and encodes, so it needs real CPU: verify the Durable Object CPU limit on Free (fallback: hourly Parquet files, or Workers Paid). Doc 07's `archive/…/events.ndjson.gz` layout becomes `events.parquet` (see "Follow-ups") |
| 4 | Data | Funnels / retention / paths | **DuckDB-WASM in the browser** | ✅ | $0 | Reads only the needed Parquet columns over HTTP range requests, so the archive proxy must pass `Range` through to R2 |
| 5 | Ingest | Collector language | **TypeScript** (Go was considered, then dropped) | ✅ | $0 | Go would have needed TinyGo/WASM bindings or Containers ($5/mo+) |
| 6 | API | Worker HTTP layer | **Plain `fetch` handlers** | (Hono was recommended) | $0 | We write a small router plus auth/CORS/rate-limit middleware ourselves (~150 lines in `packages/http`). No framework dependency, lowest CPU overhead |
| 7 | API | Validation library | **TypeBox** | (Zod 4 was recommended) | $0 | Fits doc 07's "JSON Schema is the source of truth": TypeBox definitions *are* JSON Schema. **Workers block `eval`/`new Function`**, so TypeBox's JIT `TypeCompiler.Compile` won't run there. Either generate validators at build time (`TypeCompiler.Code` → checked-in modules) or use the slower `Value.Check`. Also decide whether TypeBox becomes the source that emits the JSON Schemas in `packages/spec/schema/`, or the JSON Schemas stay hand-written (follow-up) |
| 8 | API | D1 access layer | **_Open_** (skipped twice) | Drizzle recommended | $0 | With Clerk (#13), D1 holds only `members`, `api_keys`, `audit_log`, `user_cache` and app metadata, so this choice matters less |
| 9 | Frontend | App framework | **React + Vite SPA** on Pages | ✅ | $0, no Worker CPU per page view | — |
| 10 | Frontend | Charts | **Our own renderer: Rust → WASM, WebGPU with WebGL2 fallback** | (uPlot + ECharts was recommended) | $0 hosting. Large build effort | New package `packages/charts` (Rust crate + wasm-bindgen + a thin React wrapper). Marks draw on the GPU. **Text, axes, tooltips and legends go in an HTML/SVG overlay** (GPU text is hard). Accessibility via a hidden data table and ARIA on each chart. Build order and primitives (L, R, C, B, O; stages R0–R2) are in [09 — Visualizations §4](./09-visualizations.md). The `app/` prototype keeps uPlot/ECharts as a mock |
| 11 | Frontend | UI kit / styling | **Tailwind + React Aria Components** | (shadcn/ui was recommended) | $0 | Accessible behaviour from Adobe's React Aria, styled with Tailwind (`tailwindcss-react-aria-components` plugin for state variants). We build the visual layer ourselves |
| 12 | Frontend | Routing + data fetching | **TanStack Router + TanStack Query** | ✅ | Saves Analytics Engine reads (10K/day free) by caching and deduping | Shareable dashboard filters live in typed search params |
| 13 | Auth | Auth provider | **Clerk (hosted), Hobby plan** | (Better Auth was recommended) | **$0 now.** Passkeys need **Clerk Pro, ~$25/mo** (~$20/mo yearly) | Passkeys are deferred until we pay for Pro. Users live in Clerk; D1 keeps roles and keys. Session checks are networkless JWT verification in the Worker (`jwtKey`). See [06 — Auth](./06-auth.md) |
| 14 | Auth | OAuth providers | **GitHub + Google** | ✅ | $0 | Configured in the Clerk dashboard (production needs our own OAuth apps) |
| 15 | SDK | SDK approach | **Own lightweight TS SDK + Segment-compatible API** | ✅ | $0 | Existing Segment-compatible SDKs can also point at the collector |
| 16 | Live | Live transport | **Hibernating WebSocket** from the Durable Object | ✅ | $0, stays within the Durable Object duration allowance | — |
| 17 | Tooling | Monorepo | **pnpm + Turborepo** | ✅ | $0 | Turborepo runs the `wasm-pack` build for `packages/charts`. `app/` and `packages/spec` currently use npm lockfiles and should move to pnpm |
| 18 | Tooling | Testing | **Vitest + `@cloudflare/vitest-pool-workers` + Playwright**, plus `cargo test` / `wasm-bindgen-test` for charts | ✅ | $0 | Playwright visual snapshots also cover the custom renderer |
| 19 | Ops | CI/CD | **GitHub Actions + wrangler** | ✅ | $0 within free minutes | Pipeline: test → build WASM → D1 migrations → deploy, with previews per PR |
| 20 | Ops | Observability | **Workers Logs + Sentry free** | ✅ | $0 within free quotas | Sentry for the Workers and the dashboard (including WASM panics through a hook) |

## Monthly cost after these decisions

| Item | Now | When it changes |
|---|---|---|
| Cloudflare (Workers Free) | $0 | $5/mo at ~3M events/mo, or if Parquet writing doesn't fit the Free CPU limit |
| Clerk Hobby | $0 | $25/mo (Pro) when we turn on passkeys or MFA, or pass the monthly-user cap (~50K) |
| Sentry, GitHub Actions | $0 | Only past their free quotas |
| **Total** | **$0** | **~$30/mo** with Workers Paid + Clerk Pro |

## Follow-ups from these decisions

1. ~~Archive layout in doc 07~~ **Done:** doc 07 §3 has the Parquet layout and column mapping; doc 00 has `rejected/` and `_manifest.json`. (Original note: the archive layout named `events.ndjson.gz`.) Under #3 the daily archive becomes `archive/project_id=<id>/dt=<day>/events.parquet` (the stored-row fields as columns, `properties` as a JSON string column). `incoming/` and `rejected/` stay NDJSON.gz. Doc 07 says storage formats past NDJSON map from the stored row, so the row shape itself doesn't change.
2. **Open, needs your call:** doc 07 §7.1 recommends TypeBox as the authoring source that emits `schema/*.json` and build-time validators (its open question 5). Original question: decide whether TypeBox definitions generate the JSON Schemas, or the hand-written JSON Schemas stay the source and TypeBox is used only for API inputs (#7).
3. ~~Visualization catalog follows #10~~ **Done:** [09 — Visualizations](./09-visualizations.md) §4 now defines the renderer's primitives and build order. The `app/` prototype stays on uPlot/ECharts as a throwaway mock.
4. ~~Doc numbering~~ **Done:** the catalog is now `09-visualizations.md`.
5. Pick #8 (D1 access layer) before writing the first migration.

## Sources for cost figures

- Clerk pricing (third-party, mostly consistent: Hobby free up to ~50K monthly retained users, passkeys on Pro at $25/mo): [shiftfast](https://shiftfast.dev/blog/clerk-pricing), [activepieces](https://www.activepieces.com/blog/clerk-pricing-2026-free-pro-and-business-plans), [budgetforge](https://www.budgetforge.dev/tools/clerk-pricing-2026). Check on clerk.com/pricing.
- Cloudflare limits: see [00 §8](./00-build-plan-cloudflare.md#8-free-tier-budget).
