# @analytics/charts

Own chart renderer (docs/08 #10): Rust compiled to WASM, WebGPU with a WebGL2 fallback, text in an HTML/SVG
overlay (T26). This package is the shell the primitives plug into (T24 line/area, T25 bars): a Rust crate
(`crate/`), one `Backend` trait with a WebGPU and a WebGL2 implementation, an on-demand render loop, scales and
tick selection, and a React `<Chart>` (`src/`).

## Toolchain (contributors and CI)

```sh
rustup show                          # installs the toolchain pinned in rust-toolchain.toml (+ wasm32 target)
cargo install wasm-pack --locked     # or the official installer
# Chrome (or Chromium) for `wasm-pack test --headless --chrome` (wasm-pack fetches a matching chromedriver)
```

CI wiring is T02.

## Commands

| Command                                       | What                                                                                                                                    |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm turbo build --filter @analytics/charts` | `wasm-pack build` into `pkg/` (cached by Turbo), then `tsc`                                                                             |
| `pnpm --filter @analytics/charts test`        | forbidden-API check, `cargo test`, `wasm-pack test --headless --chrome`, Vitest                                                         |
| `pnpm --filter @analytics/charts test:unit`   | the same without the browser step                                                                                                       |
| `pnpm --filter @analytics/charts test:e2e`    | Playwright against the demo (`PW_CHANNEL=chrome` uses an installed Chrome)                                                              |
| `pnpm --filter @analytics/charts demo`        | builds `pkg-debug/` (debug-panic + debug-tools), serves the demo: `?renderer=webgpu`, `?renderer=webgl2`, `?renderer=none`              |
| `pnpm --filter @analytics/charts size`        | size budget: wasm <= 150 KB gzip, JS <= 32 KB gzip (raised from 15 in T26: overlay + card, 26.1 KB used; hard ceiling for wasm: 350 KB) |

`test:e2e` and `demo` build a second WASM with the `debug-panic` and `debug-tools` cargo features (`pkg-debug/`, never
published): `__debug_panic` for the panic test and, on `Renderer`, `debug_draw_now`, `debug_read_pixel` and `debug_bench`
(T24 pixel tests and the stress benchmark). The normal build (and the size check) exports none of them. The browser
tests run with `wasm-pack test --headless --chrome crate --features debug-tools`.

## Using it

```tsx
import { Chart, setPanicReporter } from '@analytics/charts'

// once, in the dashboard (T08): this package has no Sentry dependency
setPanicReporter((e) => Sentry.captureException(new Error('charts panic: ' + e.message), { extra: e }))

<Chart spec={spec} data={null} testPattern onStatus={(s) => console.log(s)} />
```

- WASM is loaded lazily on the first `<Chart>` (or `preloadCharts()`), never on pages without a chart.
- Status: `loading` -> `ready` (`webgpu` | `webgl2`) | `no-gpu` (a normal state: show the data table) | `error`.
- Backend order lives in `src/loader.ts` (`pickBackend`): `?renderer=` / `forceBackend` (no fallback, no cache), else
  the cached winner, else WebGPU then WebGL2 on a fresh canvas.
- A Rust panic aborts the instance: the loader is poisoned, no further WASM calls are made, every chart reports
  `error: 'renderer crashed'` until the page is reloaded.

## For T24 / T25 / T26

- Add primitives by implementing pipelines against `backend::Backend` (`crate/src/backend/mod.rs`); the uniform
  block is 4 x `vec4<f32>` whose meaning is per pipeline. Allocate buffers with `Renderer::alloc_buffer_id()`.
- `Renderer::layout()` (JS: `renderer.layout()`) returns `{ plot, x: { domain, ticks }, y: { domain, ticks } }`, all in
  CSS px from the canvas top-left, y growing downward. `y_domain`, `nice_domain`, `log_domain` are in `scale.rs`.
- `<Chart onRenderer>` exposes the live renderer handle (demo and tests use it for `frames_drawn()`).
- Wasm-bindgen API notes: this crate builds against web-sys 0.3.107 / wasm-bindgen 0.2.130 (typed `Promise<T>`,
  slices instead of `js_sys::Array`, `gpu_buffer_usage` modules). Keep `Cargo.lock` committed so the
  wasm-bindgen CLI that wasm-pack downloads matches the library exactly.

## Primitive L: line and area (T24)

```tsx
const ref = useRef<ChartHandle>(null)
<Chart
  ref={ref}
  spec={{ kind: 'area', x: { type: 'time', window: 900_000 }, y: { type: 'linear' }, ariaLabel: '...' }}
  data={{ shape: 'columns', x, y: [ys], keys: ['events'], colors: Uint32Array.of(0x257de0ff) }}
/>
ref.current?.append(Float64Array.of(t), [Float32Array.of(v)])   // live tick, no re-upload
ref.current?.highlight(0)                                       // dim the others; null clears
```

- `data` (`ColumnsData`, `src/types.ts`) is replaced on identity change (`set_columns`). `append` adds points; the wrapper
  keeps `data` plus every appended point (trimmed to `spec.x.window` the way Rust compacts) in a `ColumnStore`
  (`src/columns.ts`) and exposes it to `children` through `ChartDataContext` / `useChartColumns()` (T26 reads that, never
  Rust). Errors from Rust (`columns: ...`, `append: ...`) arrive as `onStatus({ status: 'error', backend, error })`.
- Rust: `crate/src/prim/line.rs` (packing relative to an f64 origin, gaps as `3.0e38`, capacity doubling, window
  compaction, dash split, draw-call plan; all `cargo test`ed against a mock `Backend`), shaders `crate/shaders/{line,area}.*`.
  Line and area share the uniform block documented in `crate/src/prim/uniforms.rs`.
- **For T25 / T36:** `prim::PlotCtx` (domains, plot rect, scale, scissor) and `prim::uniforms::{DataUniforms, pack,
premultiplied}` are the shared data-primitive plumbing; add `prim/bars.rs` next to `line.rs` and call it from
  `Inner::draw` (`crate/src/lib.rs`) after the line calls. `DrawCall.scissor` clips a draw to the plot rect.
  `Backend::alloc_buffer(id, capacity, initial)` allocates spare capacity for append-style buffers.
  `Renderer::layout()` already reports the data domains (x from `LineData::x_domain`, y from `y_domain` / `log_domain`).
  The demo's Line section is `demo/line.tsx`; add `demo/bars.tsx` and mount it in `demo/main.tsx` the same way.
- Ticket numbers (set_columns / frame times on both backends) are printed by the demo's Stress section and by
  `line.spec.ts` (`[webgl2] stress: ...`).

## Primitive R: bars and stacked bars (T25)

```tsx
import { Chart, barsFromSeries, topNBars } from '@analytics/charts'

// vertical (stacked or grouped) bars per bucket, from InsightsResult-shaped series
const data = barsFromSeries({ timestamps, intervalMs: 86_400_000, series, colorFor, mode: 'stacked' })
<Chart spec={{ kind: 'stacked_bar', x: { type: 'time' }, y: { type: 'linear' }, ariaLabel: '...' }} data={data} />

// horizontal top-N: the category axis is y, index 0 on top
const { data, categories } = topNBars({ rows, colorFor })
<Chart spec={{ kind: 'bar', x: { type: 'linear' }, y: { type: 'category' }, categories, ariaLabel: '...' }} data={data} />
```

- `data` is `RectsData` (`src/types.ts`): `x0/x1` (Float64), `y0/y1` (Float32), `color` (0xRRGGBBAA), `series` (index into
  `keys`). Replaced on identity change (`set_rects`); the wrapper keeps it for T26 (`useChartRects()`, `store.getRects()`).
  R never bins or stacks: it draws the rows it is given. `src/presets.ts` only lays out per-bucket series.
- Rust: `crate/src/prim/rect.rs` (validation with the exact `rects: ...` Err strings, packing relative to an f64 origin,
  domains incl. category axes, draw-call plan, `cargo test`ed against a mock `Backend`), shaders
  `crate/shaders/rect.{wgsl,vert.glsl,frag.glsl}`. Instance stride 24 bytes; edges snap to whole device pixels, below 1 px
  a bar is widened to 1 px (centred horizontally, growing from `y0` vertically).
- `Renderer.set_rects(x0, x1, y0, y1, color, series, n_keys)`: **`n_keys` (= `keys.length`) is the one addition to the
  ticket's signature**; Rust needs it for the `series index out of range` / `more than 65535 keys` checks.
  `set_highlight(i)` applies to rects too.
- Category axes: `spec.x` or `spec.y` `type: 'category'` + `spec.categories`; domain `[-0.5, N - 0.5]`; `layout()` ticks
  carry `label`. On a y category axis index 0 is at the top (Rust reverses the domain in the uniform block only).
- The wrapper re-sends the spec right before `set_rects` (Rust validates rects against the spec's kind and axes).
- Demo: `demo/bars.tsx` (Bars section, `window.__demo.showBars` for pixel tests); e2e `demo/e2e/bars.spec.ts`.

## Overlay O and `<ChartCard>` (T26)

All text and interaction live in HTML/SVG over the canvas; no glyph or text code exists in `crate/`.

```tsx
import { ChartCard, OverlayChart, Delta, openPeriodStart } from '@analytics/charts'

;<ChartCard
  title="Signups are up 12 %"
  subtitle="Daily totals, last 30 days · trend line (#1)"
  spec={{
    kind: 'line',
    x: { type: 'time', bucket: 'day' },
    y: { type: 'linear' },
    ariaLabel: '...',
    dashFromX: openPeriodStart('day'),
  }}
  data={data}
  state={{ kind: 'ready' }}
  footer={{ engine: 'ae', latencyMs: 418, cache: null, sampled: false, onClick: openSqlPanel }}
/>
```

- `OverlayChart` = `<Chart>` + axes, crosshair/tooltip, legend or direct labels, hidden data table, margin logic. Use it for a
  bare chart; `ChartCard` wraps it with title, badges, the eight states and the footer. Tokens: `src/tokens.ts`.
- `ChartSpec` gains `legend?: 'auto' | 'always' | 'none'` and `x.bucket?`. `<Chart>` gains `onLayout(layout)` (once per
  animation frame after resize / spec / data changes), `describedBy`, and `ChartHandle.setHidden(mask)`.
- Rust: `layout().x.interval` (`'1s'`..`'1y'`, `'Ny'`, `null` off time axes) and `Renderer.set_hidden(mask)`. Hidden series are
  skipped in drawing and the value-axis domain / layout is recomputed over the visible ones (the x extent stays). A mask hiding
  everything is ignored; new data resets it. For rects the visible instances are re-uploaded compacted from a CPU copy (a
  hidden series in a stacked bar leaves its gap; the query did the stacking).
- Formats (`overlay/format.ts`): percent shows at most one decimal and drops a trailing `.0` (`12.5%`, `50%`, `3.4%`); all
  times are UTC. Table cells use `yFormat`; the CSV is raw (ISO 8601 UTC times, CRLF line breaks, no trailing newline).
- `Delta({ value, goodDirection })`: `value` is a fraction (`0.124` is +12.4 %).
- Demo: `demo/states.html?renderer=webgl2|webgpu|none` (one card per state, 360 x 260 charts, fixed `now`), and
  `/?overlay=1` mounts the T24 / T25 sections with the overlay. `?overlay=1` Stress feeds the 130,000 rows through `data`.
- Tests: `format.test.ts`, `hit.test.ts`, `periods.test.ts`, `tableModel.test.ts` (Vitest); e2e `overlay.spec.ts`,
  `a11y.spec.ts` (axe, focus rings, 36 px), `states.spec.ts`. The screenshot comparisons in `states.spec.ts` run only via
  `pnpm test:visual` (browser in `mcr.microsoft.com/playwright:v<pinned version>-noble`, demo served from the host;
  `test:visual:update` refreshes `demo/e2e/__screenshots__/`). Without a running Docker it prints a message and exits 0.
