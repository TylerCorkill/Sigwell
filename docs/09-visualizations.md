# 09 — Visualization Catalog: What to Chart, Rated

> Research snapshot: December 2026. Sources: Amplitude's chart guide, PostHog's insight types, Mixpanel's core reports and Heap's funnel and Journeys docs (links in §7). Ratings are our judgment for this product, not vendor claims.

This doc lists the charts we could build on top of the event pipeline in [00](./00-build-plan-cloudflare.md). It rates each by usefulness, maps it to the engine that answers it, and sets the build order for our own chart renderer ([08 #10](./08-stack-decisions.md): Rust → WASM, WebGPU with a WebGL2 fallback, text in an HTML/SVG overlay). Every chart is **data-driven**: it is a query spec plus a renderer, and the event catalog decides which charts each event gets (§2). Nothing is hand-built per event.

---

## 1. How the rating works

**Usefulness (1–5)** answers one question: *does looking at this chart change what we build or fix?*

| Score | Meaning |
|---|---|
| 5 | Core. Every analytics vendor ships it, and teams check it weekly. Missing it makes the product feel broken |
| 4 | High value for a specific, common question. Worth building in v1 |
| 3 | Useful in some situations, or needs data we don't collect yet |
| 2 | Looks good, says little. A simpler chart answers the same question better |
| 1 | Skip. Misleading, or needs heavy ML or capture we won't build |

Two more columns sit beside it:

- **Engine**: where the answer comes from, per [00 §3.6](./00-build-plan-cloudflare.md#36-query-worker). **DO** = Durable Object live windows and rollups. **AE** = Analytics Engine SQL (about 90 days, may sample). **DuckDB** = DuckDB-WASM over the R2 archive (exact, seconds).
- **Cost**: build effort. **S** = existing renderer primitives on an existing query. **M** = a new query kind. **L** = new data or new infrastructure.

**Vendor** says who ships it: Amp (Amplitude), Mix (Mixpanel), PH (PostHog), Heap.

---

## 2. Data-driven: the catalog picks the charts

Each chart is a `VizSpec`: a typed query (the same contract as `app/src/api/types.ts`) plus a render block. Dashboards in D1 store lists of `VizSpec`s, so a new chart is a row, not a code change.

```ts
interface VizSpec {
  id: string
  title: string
  query: InsightsQuery | FunnelQuery | RetentionQuery | PathsQuery
       | DistributionQuery | StickinessQuery | LifecycleQuery
  render: {
    kind: 'line' | 'area' | 'bar' | 'stacked_bar' | 'histogram' | 'heatmap'
        | 'funnel_bar' | 'sankey' | 'cohort_table' | 'number' | 'table'
    // optional overrides; the renderer picks defaults from the result shape
    yFormat?: 'count' | 'percent' | 'currency' | 'duration'
    log?: boolean
  }
}
```

New query kinds this catalog needs: `paths`, `distribution`, `stickiness`, `lifecycle`. The others exist.

**Auto-suggest rules.** When an event appears in the catalog, its property types decide which charts the UI offers by default:

| Catalog fact | Charts offered | Example from `app/src/mock/catalog.ts` |
|---|---|---|
| Any event | Trend line (total and unique users), live counter, hour × weekday heatmap | `dashboard_viewed` |
| Numeric property | Histogram, p50/p90 trend line, sum trend line | `plan_upgraded.mrr`, `dashboard_viewed.tiles` |
| String property, ≤ 20 values | Breakdown stacked bar, top-N bar | `signed_up.method`, `invite_sent.role` |
| Boolean property | Share-true trend line | (none yet) |
| Event is a step in a saved funnel | Funnel bar, conversion-over-time line, time-to-convert histogram | `signed_up` → `onboarding_completed` → `project_created` |
| Event has a `revenue`/`value` field | Revenue trend line, revenue-per-user histogram | `plan_upgraded.mrr` |
| `page` calls with `path` | Path Sankey, top-pages bar, entry/exit pages | `page_viewed` |
| `group` calls | Account-level trends and retention | (not in the mock yet) |
| `inPlan: false` | Tracking-plan health table flags it | `export_clicked` |

---

## 3. The catalog, rated

### Tier 5: build first

| # | Chart | Question it answers | Vendor | Our events | Engine | Cost | Status |
|---|---|---|---|---|---|---|---|
| 1 | **Trend line** (event segmentation) | How often does X happen, and is it going up? | Amp, Mix, PH, Heap | any | AE; DO rollups past 90 d | S | ✅ Insights page |
| 2 | **Breakdown stacked / top-N bar** | Which country, OS, plan or method drives it? | Amp, Mix, PH | `signed_up` by `method`, `checkout_started` by `plan` | AE for blob fields; DuckDB for event properties (see §5) | S | ✅ partly (country, OS, browser, referrer) |
| 3 | **Funnel bar with drop-off** | Where do people quit? | all | `signed_up` → `onboarding_completed` → `project_created` → `invite_sent`; `checkout_started` → `plan_upgraded` | DuckDB | M | ✅ Funnels page |
| 4 | **Retention cohort table / heatmap** | Do people come back? | all | start `signed_up`, return `dashboard_viewed` | DuckDB | M | ✅ Retention page |
| 5 | **Live counter + 15-min sparkline** | Is it working right now? Did the deploy break tracking? | PH (live events) | any | DO WebSocket | S | ✅ Live page. Our differentiator: vendors show a raw event list, not sub-2 s charts |
| 6 | **DAU / WAU / MAU and DAU÷MAU** | How big and how habitual is the active base? | Amp, Mix, PH | any "active" event | AE `uniq` on `distinct_id_hash`; DuckDB past 90 d | S | ❌ |

### Tier 4: build in v1

| # | Chart | Question it answers | Vendor | Our events | Engine | Cost |
|---|---|---|---|---|---|---|
| 7 | **Conversion-over-time line** | Did last week's onboarding change move conversion? | PH, Mix | any saved funnel | DuckDB | S (same query, grouped by entry week) |
| 8 | **Time-to-convert histogram** | How long between steps? Is there a long tail? | Amp, Heap, PH | `signed_up` → `plan_upgraded` (days); `checkout_started` → `plan_upgraded` (minutes) | DuckDB | S (funnel already has per-step times) |
| 9 | **Numeric property histogram** | What does a typical value look like? Bimodal? | Amp, Mix | `plan_upgraded.mrr`, `dashboard_viewed.tiles`, `onboarding_completed.steps_skipped` | AE for `value` and `duration_ms` (doubles 2–3); DuckDB for other numbers | S |
| 10 | **Sankey: constrained flows** (fixed start or end, ≤ 4 steps, top 8 per column) | What do people do right after signup? What leads to checkout? | Amp Journeys, Mix Flows, PH Paths, Heap Journeys | `signed_up` → next 3 events; anything → `checkout_started` | DuckDB (window over `session_id`, ordered by time) | M |
| 11 | **Acquisition Sankey**: referrer → landing path → signup | Which sources bring people who actually sign up? | Amp, PH web | `page_viewed.referrerDomain`, `path`, `signed_up` | DuckDB | M. Fixed 3 columns, so it stays readable |
| 12 | **Stickiness histogram** (days active per week, 1–7) | Is this a daily habit or a weekly chore? | Amp, PH | `dashboard_viewed`, `project_created` | DuckDB | M |
| 13 | **Lifecycle stacked bar** (new / returning / resurrecting / dormant) | Is growth from new users or from keeping old ones? | Amp, PH | any active event | DuckDB | M |
| 14 | **Event frequency histogram** (events per user per period) | Are a few power users doing everything? | Amp, Mix | `dashboard_viewed`, `export_clicked` | DuckDB | S |
| 15 | **Retention curve** (line per cohort, or one averaged line) | Where does retention flatten? | Amp, Mix, PH | same as #4 | DuckDB | S (same data as #4) |
| 16 | **Data table: many metrics × one breakdown** | Compare signup, activation and upgrade rates per channel side by side | Amp Data Tables | any | AE + DuckDB | M |
| 17 | **Tracking-plan health table** (unplanned events, missing required props, volume change) | Is our data trustworthy? | Amp Data, Segment Protocols | `export_clicked` (`inPlan: false`) | D1 plan + AE volumes | S. Setup page already has the inputs |
| 18 | **Pipeline health** (ingest lag, DLQ by reason, collector p99) | Is the pipeline losing or delaying data? | none (internal) | pipeline metrics | DO + Worker metrics | ✅ Pipeline page |

### Tier 3: build when the data or the question shows up

| # | Chart | Why only a 3 | Vendor | Engine | Cost |
|---|---|---|---|---|---|
| 19 | **Hour × weekday heatmap** | Good for picking release or email times. Rarely changes a product decision | Amp, Mix | AE | S |
| 20 | **Open-ended path Sankey** (any start, any depth) | The chart people ask for, and the one that turns to spaghetti past three steps. Ship #10 and #11 first; offer this with forced pruning (top-N, min share, collapse "other") | Amp, PH, Heap | DuckDB | M |
| 21 | **Impact before/after** (rate of B before vs after first use of A) | Answers "did this feature help?", but it's easy to read as causal when it's correlation | Amp Impact Analysis | DuckDB | M |
| 22 | **Correlation heatmap** (which early events predict week-2 retention) | The "aha moment" chart. Needs enough users per cell to mean anything; at our volume most cells are noise | Amp Compass | DuckDB | M |
| 23 | **Session length / events-per-session histogram** | We have no session-end event; length has to be inferred from first and last event in `session_id` | PH, Heap | DuckDB | S |
| 24 | **Account-level views** (active accounts, seats per account) | Matters a lot for B2B, but the mock sends no `group` calls yet | Amp Accounts, Mix Group Analytics, PH Groups | DuckDB | L (needs `group` calls) |
| 25 | **MRR movement waterfall** (new, expansion, contraction, churn) | Only `plan_upgraded` exists; no downgrade or cancel events | billing tools | DuckDB | L (needs events) |
| 26 | **Country choropleth** | Pretty. A sorted bar (#2) ranks countries more clearly; keep the map as an optional view | PH web, Plausible-style tools | AE | S |
| 27 | **Funnel small multiples by breakdown** | Clear for 2–5 segments; unreadable past that. Default funnel breakdown to grouped bars instead | Mix, PH | DuckDB | S |

### Tier 1–2: skip or keep as cosmetics

| # | Chart | Score | Why |
|---|---|---|---|
| 28 | Pie / donut | 2 | Only fine for 2–3 shares that sum to 100%. Bars (#2) read better |
| 29 | Trapezoid "funnel shape" | 2 | Widths mislead; drop-off % is hard to read. Use #3 |
| 30 | Chord diagram of event co-occurrence | 2 | Hard to read; a Sankey or a co-occurrence table says the same |
| 31 | Gauges / radial KPIs | 1 | A big number with a sparkline and delta does it in less space |
| 32 | Personas / behavioral clustering | 1 | Needs ML and lots of users; easy to over-read at our scale |
| 33 | Click heatmaps, scroll maps, session replay | 1 | Needs DOM capture, not events. Different product (Hotjar, PostHog replay) |
| 34 | 3D charts, word clouds | 1 | No |

---

## 4. Renderer primitives and build order

Every chart in §3 is something we draw ourselves (`packages/charts`). Charts are not separate components; they are compositions of a few **GPU mark primitives** plus an **HTML/SVG overlay** for text. So the build order is the order in which primitives unlock the most useful charts.

### 4.1 Primitives

| ID | Primitive | Drawn as | Charts it unlocks |
|---|---|---|---|
| **L** | Polyline / area | Instanced line segments with joins; area as a triangle strip to a baseline | #1, #5 (sparkline), #6, #7, #15, p50/p90 trends |
| **R** | Rect | Instanced quads, one per bar or cell, with a color per instance | Bars and stacked bars (#2, #13, #21, #27), funnel bars (#3), every histogram (#8, #9, #12, #14, #23), heatmap and cohort grids (#4, #19, #22) |
| **C** | Color scale + legend | Sequential and diverging ramps on the GPU; the legend lives in the overlay | #4, #19, #22 |
| **B** | Ribbon | Cubic band between two nodes, tessellated to triangles; nodes are **R** | Sankeys (#10, #11, #20) |
| **O** | Overlay (not GPU) | HTML/SVG: axes, ticks, labels, tooltips, legends, crosshair, the hidden data table and ARIA | Every chart. Big-number tiles (#5) and tables (#16, #17, #18) are **overlay only** and use React Aria `Table`, not the renderer |

Not built: polygon fill for maps (#26 stays a sorted bar), arcs for pies (#28) and chords (#30).

Two rules keep the renderer small:

- **The query does the math, the renderer draws.** Binning, stacking offsets, cohort percentages and Sankey link values come back from AE or DuckDB as rows. A histogram is just **R** over `(bin_start, bin_end, count)` rows. The only layout code in Rust is axis scales, tick choice and the Sankey node layout.
- **One input shape per primitive.** **L** takes columnar `(x[], y[][])`, **R** takes `(x0, x1, y0, y1, color)` columns, **B** takes `(source, target, value)` rows. `VizSpec.render.kind` (§2) is a preset that maps a query result to those inputs.

### 4.2 Build order

| Step | Primitives | Charts done | Usefulness covered | Ships with |
|---|---|---|---|---|
| **R0** | **L** (line, area) + **R** (bar, stacked bar) + **O** (axes, tooltip, hidden table) | #1, #2, #5, #6 + tables #18 | 4 of the 6 tier-5 charts | v0, per [00 §7](./00-build-plan-cloudflare.md#7-delivery-phases) ("renderer core plus time-series line/bar") |
| **R1** | **R** as grid + **C** | #3, #4 (completes tier 5), #7, #8, #9, #12, #13, #14, #15; tables #16, #17 | All of tier 5; 10 of the 12 tier-4 charts (with #18 from R0) | v1, with DuckDB-WASM |
| **R2** | **B** + Sankey node layout | #10, #11, then #20 | The last 2 tier-4 charts | v1b, with the `paths` query kind |
| **later** | nothing new | #19, #21–#25, #27 | Tier 3 | When data and questions appear |

After R1, every chart up to tier 3 except the Sankeys is **L**, **R** or overlay. R2 is the only step that adds a new GPU primitive.

### 4.3 Where WebGPU pays off, and where it doesn't

| Chart | Marks at our volume | Notes |
|---|---|---|
| Sankeys (#10, #11, #20) | hundreds of ribbons, each many triangles | Hover-highlight of a whole path redraws every ribbon; the GPU keeps this smooth |
| Minute-level trend × breakdown (#1, #2) | 90 days × 1,440 min ≈ 130K points per series, × up to 20 series | Live append without re-uploading the whole buffer |
| Large cohort / correlation grids (#4, #22) | daily cohorts × 90 days ≈ 8K cells | Fine on GPU; the labels are what's expensive, so the overlay only labels visible cells |
| Funnels, small bar charts, histograms | tens of marks | Mostly overlay text; the GPU barely matters |
| Tables, number tiles | none | Pure HTML |

At ≤ 3M events/month most charts draw fewer than 1,000 marks. The GPU path matters for the first two rows, which are also the hardest to make smooth any other way.

---

## 5. Constraints from our stack

- **AE only sees its fixed fields** ([00 §3.4](./00-build-plan-cloudflare.md#34-workers-analytics-engine-interactive-store)): `blob1–12` are event, user hash, session, path, referrer, country, region, OS, browser, device type, UTM source and campaign; `blob13–20` hold up to 8 per-project **promoted properties** from D1; doubles hold time, value, duration and count. Breaking down by any other event property (for example `method` unless promoted) goes to DuckDB.
- **AE samples at high rates.** Histograms and uniques from AE must weight by `_sample_interval`; show a "sampled" badge when it applies. DuckDB is exact.
- **Sankeys cost the most to query.** Paths need every event of every session in range, ordered. Cap the default range at 7–14 days in DuckDB-WASM and say so on the chart.
- **Renderer fallback.** WebGPU falls back to WebGL2 ([08 #10](./08-stack-decisions.md)). Every primitive above must exist in both backends, so keep shaders to instanced quads and triangle strips; nothing that needs compute shaders in the draw path.
- **The `app/` prototype** still draws with uPlot and ECharts. It's a throwaway mock per 08, so the "✅" status in §3 means the screen exists in the mock, not in `packages/charts`.

---

## 6. Data gaps the catalog exposes

| Missing | Unlocks |
|---|---|
| `group` calls with an account id | #24 account views; account-level retention |
| `plan_downgraded`, `plan_cancelled` | #25 MRR waterfall; churn in #13 |
| `session_started` / `session_ended` (or SDK heartbeat) | accurate #23 |
| `feature_used` with a `feature` property, instead of one event per feature | #21 and #22 with a manageable number of events |
| `export_clicked` added to the tracking plan | clears the #17 warning |

---

## 7. Sources

- Amplitude: [Find the right chart for your analysis](https://amplitude.com/docs/analytics/charts/find-the-right-chart) (Event Segmentation, Funnels, Journeys, Retention, Stickiness, Lifecycle, Data Tables, Impact Analysis, Personas); [Compass](https://www.amplitude.com/docs/analytics/charts/compass)
- PostHog: [Creating insights](https://posthog.com/docs/product-analytics/insights.md) (trends, funnels, retention, paths, stickiness, lifecycle, SQL); [Lifecycle](https://posthog.com/docs/product-analytics/lifecycle.md)
- Mixpanel: [Reports overview](https://docs.mixpanel.com/docs/reports/overview) (Insights, Funnels, Flows, Retention)
- Heap: [See how long it takes users to convert](https://help.heap.io/hc/en-us/articles/37271980855313-See-how-long-it-takes-users-to-convert); [Journeys overview](https://help.heap.io/hc/en-us/articles/37271995564433-Journeys-overview); [Average time between two events](https://help.heap.io/hc/en-us/articles/37271955243281-Measure-the-average-time-between-two-events)
