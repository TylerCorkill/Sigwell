import { lazy, Suspense, type HTMLAttributes, type ReactNode, type Ref } from 'react'
import type { ChartData, ChartHandle, ChartSpec, ColumnsData } from '@analytics/charts'
import type { QueryMeta } from '@analytics/query-spec'

// The charts package (and its WASM glue) loads only when a page with a chart renders: this file
// holds the props and a lazy boundary, `ChartPanelImpl.tsx` the real `ChartCard` mapping. Tests of
// other pages therefore never import `@analytics/charts`.
const Impl = lazy(() => import('./ChartPanelImpl'))

/** `#rrggbb` to `0xRRGGBBFF` (what `ColumnsData.colors` wants). */
export function rgba(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return 0x9c9c9cff
  return ((parseInt(m[1]!, 16) << 8) | 0xff) >>> 0
}

/** Columns data may omit `colors`: the panel fills them from `colors` (T30). */
export type PanelData =
  (Omit<ColumnsData, 'colors'> & { colors?: Uint32Array }) | Exclude<ChartData, ColumnsData>

export type ChartPanelState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'empty'; event: string; rangeLabel: string; text?: string }
  | { kind: 'ready' }

export interface ChartPanelProps {
  title: string
  subtitle?: string
  spec: ChartSpec
  data: PanelData | null
  /** Colour per series key (`#rrggbb`), in legend order. */
  colors: Record<string, string>
  state: ChartPanelState
  /** T28: marks the footer sampled from `meta`. T30 renders its own footer instead. */
  sampled?: boolean
  /** The last bucket is still open: it draws dashed and the card shows the `partial` badge. */
  partialLast?: boolean
  onRetry: () => void
  /** Footer source; no footer while loading or on error. */
  meta?: QueryMeta
  height?: number
  /** `line`: 12x3 swatch; `square`: 10x10. */
  legend?: 'line' | 'square'
  /** Event names are shown in the mono font. */
  monoLegend?: boolean
  /** Attributes on the wrapper div (test ids, data-*): present in every state, also while the chunk loads. */
  /** Draw the chart's own legend (T26 auto: direct labels or legend) instead of the card-header one (T30). */
  chartLegend?: boolean
  /** Keep drawing `data` and the footer while loading or after an error (under T26's scrim). T30. */
  keepData?: boolean
  /** Rendered under the chart inside the card instead of T26's `footer` (T30's `QueryFooter`). */
  footerSlot?: ReactNode
  chartRef?: Ref<ChartHandle>
  /** `data-card` value */
  id?: string
  rootProps?: HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string | undefined>
}

/**
 * The dashboard's only chart wrapper: maps a page's data + query state onto T26's `ChartCard` (so a
 * prop rename in `packages/charts` only touches `ChartPanelImpl.tsx`) and wires charts panics to
 * Sentry once the WASM has loaded. T30 reuses it.
 */
export function ChartPanel(p: ChartPanelProps) {
  return (
    <div {...p.rootProps}>
      <Suspense
        fallback={
          <div
            aria-busy="true"
            className="rounded-xl border border-line bg-surface"
            style={{ height: (p.height ?? 260) + 90 }}
          />
        }
      >
        <Impl {...p} />
      </Suspense>
    </div>
  )
}
