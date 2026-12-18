# Sigwell: dashboard prototype

A clickable prototype of the dashboard app from [docs/02-architecture.md](../docs/02-architecture.md) §3.9: React + TypeScript, **uPlot** for time series and **ECharts** for funnels and retention. Every screen runs on synthetic data from an in-browser mock of the Query API and the live gateway.

Throwaway prototype on mock data; it is in the pnpm workspace only so it keeps typechecking against `@analytics/spec`. Not deployed.

```bash
pnpm install && pnpm --filter @analytics/prototype dev   # http://localhost:5173
```

## Screens

| Screen | What it shows | Architecture piece it exercises |
|---|---|---|
| Overview | KPI tiles, live events/s (10 s windows), DAU, activation trends | Live gateway + Redis window, ClickHouse rollups |
| Live events | Streaming enriched events, per-10 s counts, event JSON inspector | Enricher output, Segment-Spec payload |
| Insights | Event trends with measure, breakdown, range and interval; chart or table | Typed `InsightsQuery` → ClickHouse SQL |
| Funnels | Ordered conversion within a window, with breakdowns and step timing | `windowFunnel()` |
| Retention | Cohort heatmap and retention curve, daily or weekly | Cohort SQL over `events` |
| Pipeline health | Collector → Kafka → enricher → ClickHouse / Redis / archive, DLQ, storage tiers | Doc 02 §2 and §4 |
| Data & setup | Project, write key, SDK snippet, tracking plan | Postgres metadata, tracking-plan validation |

Every query card has a footer showing which tier served the query (rollup, raw ClickHouse, or archive), its latency, and the SQL it would compile to.

## Layout

```
src/api/types.ts     query specs and results: the contract with the real Query API
src/api/client.ts    the one switch point: swap mockApi for an HTTP + WebSocket client
src/mock/            synthetic product (catalog.ts) and the mock API + live simulator
src/components/      uPlot and ECharts wrappers, cards, controls
src/pages/           one file per screen
src/theme.ts         validated chart palette; each event/country/OS keeps one colour everywhere
```

## Not real yet

- No backend: no SDK, collector, Kafka, or ClickHouse. Volumes are sized to v0 (~7M events/month).
- Buttons for DLQ replay, inspecting samples, and adding events to the tracking plan are disabled stubs.
- Light mode only; no auth, saved dashboards, or project switching.
