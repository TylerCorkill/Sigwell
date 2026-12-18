---
type: adr
project: "[[sigwell]]"
summary: "Charts are drawn by our own Rust→WASM renderer (WebGPU with a WebGL2 fallback) in packages/charts, with text in an HTML/SVG overlay, built in stages R0–R2 from five primitives."
status: accepted
date: 2026-12-08
supersedes:
superseded_by:
---
# Build our own chart renderer in Rust/WASM on WebGPU

## Context
uPlot plus ECharts was the recommended chart stack ([08](../08-stack-decisions.md) #10). The decision was to build our own renderer instead. The visualization catalog ([doc 09](../09-visualizations.md)) lists 34 chart types to support.

## Decision
- Build `packages/charts`: a Rust crate compiled to WASM with wasm-bindgen, plus a thin React wrapper. Marks are drawn on **WebGPU, with a WebGL2 fallback**, so no compute shaders are used in the draw path.
- **Text, axes, tooltips and legends go in an HTML/SVG overlay.** Each chart gets a hidden data table and ARIA labels for accessibility.
- **Five primitives:** L (lines and areas), R (instanced rectangles), C (colour scales), B (Sankey ribbons) and O (the overlay). Queries do the math; the renderer only draws (doc 09 §4).
- **Build order:**
  - R0 = L + R + O, the v0 time-series tiles.
  - R1 = grids and colour scales, for heatmaps and cohort tables.
  - R2 = Sankey ribbons.
- **Size budget:** at most 150 KB gzipped of WASM per ticket, with a hard ceiling of 350 KB for the whole renderer. The JS glue budget was raised from 15 KB to 32 KB gzipped during v0; it is 26.1 KB now.

## Alternatives considered
- **uPlot + ECharts** (recommended). Little build effort. The `app/` prototype keeps them as a throwaway mock.

## Consequences
- This is the largest single piece of new work in the plan.
- Frame-time targets (4–16.7 ms) were only measured with software rendering (45–350 ms). Real-GPU timings and visual snapshot baselines still need hardware and Docker ([doc 11](../11-setup-guide.md) Part 12).
- Playwright visual snapshots cover the renderer.
