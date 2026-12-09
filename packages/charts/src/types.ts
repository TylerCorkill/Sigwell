import type { ReactNode } from 'react'

export type BackendKind = 'webgpu' | 'webgl2' | 'none'
export type ChartStatus = 'loading' | 'ready' | 'no-gpu' | 'error'

export interface ChartSpec {
  /** v0 presets (09 §2 VizSpec.render.kind); T36/T47 add 'heatmap' | 'cohort_table' | 'histogram' | 'funnel_bar' | 'sankey'. */
  kind: 'line' | 'area' | 'bar' | 'stacked_bar'
  x: { type: 'time' | 'linear' }
  y: { type: 'linear' | 'log'; min?: number; max?: number }
  yFormat?: 'count' | 'percent' | 'currency' | 'duration'
  /** Required; becomes the canvas aria-label (T26 adds the hidden table). */
  ariaLabel: string
}

export type ChartData =
  | { shape: 'columns'; x: Float64Array; y: Float32Array[]; keys: string[] } // L input, filled in by T24
  | {
      shape: 'rects'
      x0: Float32Array
      x1: Float32Array
      y0: Float32Array
      y1: Float32Array
      color: Uint32Array
      keys: string[]
    } // R input, T25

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
  /** Overlay slot, positioned absolutely over the canvas (T26 fills it). */
  children?: ReactNode
}

// ---- Rust layout (crate/src/frame.rs) ---------------------------------------

export interface Tick {
  value: number
  /** CSS px relative to the canvas top-left, y growing downward */
  px: number
}
export interface AxisLayout {
  domain: [number, number]
  ticks: Tick[]
}
export interface Layout {
  plot: { x: number; y: number; w: number; h: number }
  x: AxisLayout
  y: AxisLayout
}

// ---- Minimal view of the wasm-bindgen output (pkg/pulse_charts.d.ts) ------------
// Declared here (not imported) so `typecheck` works before `build:wasm` has produced pkg/.

export interface RendererHandle {
  backend(): string
  resize(cssW: number, cssH: number, dpr: number): void
  set_spec(spec: unknown): void
  set_test_pattern(on: boolean): void
  layout(): Layout
  frames_drawn(): number
  request_frame(): void
  destroy(): void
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
  }
  /** Only in a `debug-panic` build. */
  __debug_panic?: () => void
}
