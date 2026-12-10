# Analytics & Tracking Platform: Design Docs

| Doc | What's in it |
|---|---|
| **[00 — Build Plan: Cloudflare-only](./00-build-plan-cloudflare.md)** | **Current plan.** $0/month on Cloudflare's free plan (Workers, R2, Durable Objects, Analytics Engine, D1, Pages). Maps each doc 02 component to its Cloudflare counterpart, with a free-tier budget and the upgrade path |
| [01 — Platform Landscape](./01-platform-landscape.md) | Reference docs for Amplitude, PostHog, Segment, and Mixpanel. What we copy from each, plus vendor pricing |
| [02 — Scale-out Architecture](./02-architecture.md) | Target design past the free tier: Kafka, ClickHouse, Redis, Iceberg. Components, schema, reliability, phases |
| [03 — Storage & Pricing](./03-storage-and-pricing.md) | Storage tiers, database / log / object-store options, cost model at 10M, 500M and 10B events/mo, build vs buy |
| [04 — Hosting](./04-hosting.md) | Five hosting options (AWS managed, separate managed services, BYOC, self-hosted Kubernetes, bare metal), edge collector, cost per option, migration path |
| [05 — Free-Tier Hosting & Cost Savings](./05-free-tier.md) | $0/month stacks for a personal project (Cloudflare front door + ClickHouse, all-Cloudflare, Tinybird), what to cut, guarantees to keep, free-tier traps, cost levers |
| [06 — Auth: Clerk](./06-auth.md) | Clerk (Hobby, $0) for GitHub/Google sign-in. Passkeys deferred to Clerk Pro (~$25/mo). Networkless JWT checks in Workers, per-project roles, write keys and access tokens in D1 |
| [07 — Event Schema](./07-event-schema.md) | Wire, stored and derived event shapes (JSON Schema + TS types + worked examples in `packages/spec`), versioning rules, and the 19 decisions that keep us out of a rewrite |
| [08 — Stack Decisions](./08-stack-decisions.md) | All 20 tech-stack choices with the option picked, cost impact and follow-ups (Parquet archive, Rust/WASM charts, Clerk, TypeBox, plain fetch handlers…) |
| [09 — Visualization Catalog](./09-visualizations.md) | 34 chart types from Amplitude, Mixpanel, PostHog and Heap, rated 1–5 for usefulness, mapped to our events and engines, with a data-driven `VizSpec` and the build order for our WebGPU chart renderer |
| [10 — Free-tier Verification](./10-free-tier-verification.md) | T04 spike results: each free-tier limit from docs 00 and 06 checked against current Cloudflare and Clerk docs (confirmed / changed / unverified), with evidence, read dates and what still needs a real account |
| [10 - v0 Load Test](./10-v0-load-test.md) | T32: v0 end-to-end test, load test on `preview` at the 3M events/month rate, and the measured-vs-budget table for the free tier (harness built; deployed numbers pending an account) |
| [11 — Setup guide](./11-setup-guide.md) | Step-by-step account setup to go from placeholders to a running v0: Clerk, local run, e2e, Cloudflare, secrets, GitHub, deploy, load test, hardware checks |
| [12 — Multi-agent builds](./12-multi-agent-builds.md) | How a lead builds tickets with parallel agents: the agent brief, the post-merge `merge-check`, the reviewer wave, what each Linear status means, and the comment written when a ticket moves |
| [arch/ — Architecture Decision Records](./arch/README.md) | One file per architecture decision (context, decision, alternatives, consequences), mirrored in the brain vault |
| [diagrams/architecture.html](./diagrams/architecture.html) | Standalone architecture diagram (open in a browser) |
| [../app](../app/README.md) | Clickable dashboard prototype on mock data (React, uPlot, ECharts) |

## One-paragraph summary

**What we build first ([00](./00-build-plan-cloudflare.md)), at $0/month:**
- SDKs send batched Segment-Spec events to a **Cloudflare Worker collector**.
- The collector acknowledges a batch only after it is stored twice: in **R2** (one object per batch, named by a hash of its event IDs) and in a per-project **Durable Object**.
- That object pushes live charts to the dashboard over WebSocket in under 2 s, keeps counts forever, and writes one archive file per day to R2.
- Each new event is also written to **Workers Analytics Engine**, which serves trend and breakdown queries over about 3 months.
- Funnels, retention and ad-hoc SQL run exactly in **DuckDB-WASM** over the daily Parquet archive in R2.
- **D1** holds metadata, roles and keys, and **Pages** hosts the React dashboard, which draws charts with our own Rust/WASM renderer.
- Dashboard users sign in with **GitHub/Google through Clerk** ([06](./06-auth.md)); passkeys come with Clerk Pro. SDKs use write-only project keys.
- The free ceiling is about 3M events/month. Workers Paid at $5/month is the next step.

**What we grow into ([02](./02-architecture.md)):**

SDKs send Segment-Spec events to a stateless **Rust collector**. The collector acknowledges a batch only after it is durably written to **Kafka/Redpanda**. A stream **enricher** validates each event, adds geo and device data, resolves identity, and dedupes on `messageId`. From there, events go three ways: to **ClickHouse** for interactive queries (SSD for 30 days, then S3-backed storage to 13 months), to a **Redis aggregator** that pushes live charts over WebSocket in under 2 s, and to **Parquet/Iceberg on S3** as the permanent, replayable source of truth. A Go/TypeScript query API and a React + uPlot/ECharts frontend sit on top. At scale, infrastructure costs come to about **$4–7 per million events at 500M/mo** and **about $1–2 per million at 10B/mo**. Vendors charge roughly $20–280 per million.
