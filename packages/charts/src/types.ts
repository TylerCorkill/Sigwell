import type { ReactNode, Ref } from 'react'

export type Bucket = 'second' | 'minute' | 'hour' | 'day' | 'week' | 'month'
export type BackendKind = 'webgpu' | 'webgl2' | 'none'
export type ChartStatus = 'loading' | 'ready' | 'no-gpu' | 'error'

export interface ChartSpec {
  /** v0 presets (09 §2 VizSpec.render.kind); T36/T47 add 'heatmap' | 'cohort_table' | 'histogram' | 'funnel_bar' | 'sankey'. */
  kind: 'line' | 'area' | 'bar' | 'stacked_bar'
  /**
   * x domain: `window` (ms, or x units for 'linear') makes it `[lastX - window, lastX]` (live sliding window, old points
   * are dropped); else `min` / `max` are each used if given and the missing end comes from the data.
   */
  x: {
    type: 'time' | 'linear' | 'category'
    min?: number
    max?: number
    window?: number
    /** Bucket of the data (T26 tooltip header, bar buckets); pages set it from the query interval. Inferred from the x spacing when missing. */
    bucket?: Bucket
  }
  /**
   * `category` is for horizontal bars (T25): `y: { type: 'category' }` + `x: { type: 'linear' }` as the value axis
   * (index 0 at the top). Only one axis may be `category`; `time` is only allowed on x.
   */
  y: { type: 'linear' | 'log' | 'category'; min?: number; max?: number }
  /** Labels of the `category` axis, one per integer index (`layout()` returns them as tick labels for T26). */
  categories?: string[]
  yFormat?: 'count' | 'percent' | 'currency' | 'duration'
  /** T26: `auto` = direct labels for line charts with 2 to 6 series that are >= 320 px wide, else a legend (2+ series). */
  legend?: 'auto' | 'always' | 'none'
  /** CSS px, overrides the default margins (tests and T26). */
  margins?: { top: number; right: number; bottom: number; left: number }
  /** Line width in CSS px, default 2. */
  lineWidth?: number
  /** Line segments ending at a point with x >= this draw dashed (the "Open period" state), so the segment into the
   *  open bucket is dashed. Never affects area fills. */
  dashFromX?: number
  /** Required; becomes the canvas aria-label (T26 adds the hidden table). */
  ariaLabel: string
}

/** Primitive L input (09 section 4.1). */
export interface ColumnsData {
  shape: 'columns'
  /** ms epoch for x.type 'time', plain numbers for 'linear'; non-decreasing; length n */
  x: Float64Array
  /** one array per series, each length n; NaN = no value (gap) */
  y: Float32Array[]
  /** series key per y array (event name, country...), used by the T26 legend / tooltip */
  keys: string[]
  /** one 0xRRGGBBAA per series; the caller resolves it with colorFor(key, scope). The renderer never picks colours. */
  colors: Uint32Array
}

/**
 * Primitive R input (09 section 4.1, T25): `(x0, x1, y0, y1, color)` rows, drawn as given (the query does the maths).
 * All five typed arrays have the same length n (<= 200,000). Screen terms: a horizontal top-N bar has `x0..x1` = value
 * range and `y0..y1` = category band (`i - 0.4 .. i + 0.4`).
 */
export interface RectsData {
  shape: 'rects'
  /** data space; ms epoch for x.type 'time' (Float64: f32 cannot hold epoch ms), indices for 'category' */
  x0: Float64Array
  x1: Float64Array
  /** data space; `y0 < y1` is not required (the renderer normalises; `y0` is the baseline end for the 1 px minimum) */
  y0: Float32Array
  y1: Float32Array
  /** 0xRRGGBBAA per rect, resolved by the caller with colorFor(key, scope) */
  color: Uint32Array
  /** per rect: index into `keys` (highlight, legend, tooltip) */
  series: Uint16Array
  /** series keys (event name, country...) */
  keys: string[]
}

export type ChartData = ColumnsData | RectsData

export interface ChartStatusEvent {
  status: ChartStatus
  backend: BackendKind | null
  error?: string
}

export interface ChartProps {
  spec: ChartSpec
  /** null = nothing to draw yet */
  data: ChartData | null
  /** CSS px, default 260; width always fills the parent */
  height?: number
  /** tests only */
  forceBackend?: BackendKind
  /** this ticket's demo */
  testPattern?: boolean
  onStatus?: (s: ChartStatusEvent) => void
  /** Called with the live renderer handle (null when it goes away). Demo/tests use it for `frames_drawn()`. */
  onRenderer?: (r: RendererHandle | null) => void
  /** Overlay slot, positioned absolutely over the canvas (T26 fills it). Reads the data through `ChartDataContext`. */
  children?: ReactNode
  /** React 19 `ref` prop: `append` / `highlight` for live charts. */
  /**
   * Fired (at most once per animation frame) after `resize`, `set_spec`, `set_columns`, `append_columns`, `set_rects`
   * and `set_hidden` with the renderer's new `layout()` (T26 axes read it).
   */
  onLayout?: (layout: Layout) => void
  /** `id` of the element describing the chart (T26: the hidden data table); set as the canvas `aria-describedby`. */
  describedBy?: string
  ref?: Ref<ChartHandle>
}

/** Imperative handle (T24). Live tiles call `append` once per tick instead of rebuilding `data`. */
export interface ChartHandle {
  /** Adds points to every series: same series count, `x[0] >=` the last x. Shape errors go to `onStatus` as `error`. */
  append(x: Float64Array, y: Float32Array[]): void
  /** Dims every series except `series` and draws it on top; `null` clears. */
  highlight(series: number | null): void
  /** T26 legend: one byte per index into `keys`, 1 = hidden; `null` shows all. Reset by a new `data` identity. */
  setHidden(mask: Uint8Array | null): void
}

/** What the wrapper owns for T26's hidden table and tooltip: `data` plus every appended point, trimmed to the x window. */
export interface ChartDataStore {
  get(): ColumnsData | null
  /** The `rects` data (T25), or null. */
  getRects(): RectsData | null
  /** `useSyncExternalStore`-compatible: called after `data` is replaced or points are appended. */
  subscribe(cb: () => void): () => void
}

// ---- Rust layout (crate/src/frame.rs) ---------------------------------------

export interface Tick {
  value: number
  /** CSS px relative to the canvas top-left, y growing downward */
  px: number
  /** Category axes: `categories[value]` */
  label?: string
}
export interface AxisLayout {
  domain: [number, number]
  ticks: Tick[]
  /** Time axes: the interval `ticks_time` chose (`1s` ... `1y`, `Ny`); `null` on other axes. */
  interval: string | null
}
export interface Layout {
  plot: { x: number; y: number; w: number; h: number }
  x: AxisLayout
  y: AxisLayout
}

// ---- Minimal view of the wasm-bindgen output (pkg/sigwell_charts.d.ts) ------------
// Declared here (not imported) so `typecheck` works before `build:wasm` has produced pkg/.

export interface RendererHandle {
  backend(): string
  resize(cssW: number, cssH: number, dpr: number): void
  set_spec(spec: unknown): void
  set_test_pattern(on: boolean): void
  /** `ys` is an array of Float32Array. Throws the `columns: ...` error strings. */
  set_columns(x: Float64Array, ys: Float32Array[], colors: Uint32Array): void
  /** Throws the `append: ...` error strings. */
  append_columns(x: Float64Array, ys: Float32Array[]): void
  clear_columns(): void
  /** Throws the `rects: ...` error strings. `nKeys` = `keys.length`. */
  set_rects(
    x0: Float64Array,
    x1: Float64Array,
    y0: Float32Array,
    y1: Float32Array,
    color: Uint32Array,
    series: Uint16Array,
    nKeys: number,
  ): void
  clear_rects(): void
  /** -1 = none */
  set_highlight(series: number): void
  /** One byte per series index into `keys`, 1 = hidden (T26). */
  set_hidden(mask: Uint8Array): void
  layout(): Layout
  frames_drawn(): number
  request_frame(): void
  destroy(): void
  // debug-tools build only (the demo and e2e use it; the shipped wasm does not export these)
  debug_draw_now?(): void
  debug_read_pixel?(xCss: number, yCss: number): Uint8Array
  debug_bench?(frames: number): Promise<number>
}

export interface RendererEvent {
  type: 'recovered' | 'fatal-lost'
  backend: 'webgpu' | 'webgl2'
}

export interface PanicReport {
  message: string
  location: string
}

export interface WasmModule {
  default: (input?: unknown) => Promise<unknown>
  create_renderer: (
    canvas: HTMLCanvasElement,
    kind: string,
    onEvent: (e: RendererEvent) => void,
  ) => Promise<RendererHandle>
  ticks_linear: (min: number, max: number, target: number) => Float64Array
  ticks_time: (minMs: number, maxMs: number, target: number) => Float64Array
  set_panic_reporter: (cb: (e: PanicReport) => void) => void
  debug_counters: () => {
    live_renderers: number
    contexts_created: number
    contexts_destroyed: number
    /** Bytes sent to the GPU by data primitives (T24). */
    bytes_uploaded: number
  }
  /** Only in a `debug-panic` build. */
  __debug_panic?: () => void
}
