import { useEffect, useMemo, type ReactNode, type Ref } from 'react'
import {
  ChartCard,
  openPeriodStart,
  type CardFooter,
  type CardState,
  type ChartData,
  type ChartHandle,
  type ChartSpec,
  type ColumnsData,
} from '@analytics/charts'
import { wireChartsPanics } from './chartsObservability'

/** `'#rrggbb'` to `0xRRGGBBAA`. */
export function rgba(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return 0x9c9c9cff
  return ((parseInt(m[1]!, 16) << 8) | 0xff) >>> 0
}

/** Columns data whose per-series `colors` the panel fills in from the `colors` map (key to `#rrggbb`). */
export type PanelData =
  (Omit<ColumnsData, 'colors'> & { colors?: Uint32Array }) | Exclude<ChartData, ColumnsData>

export interface ChartPanelProps {
  /** States the finding; the page decides the text. */
  title: string
  subtitle?: string
  spec: ChartSpec
  data: PanelData | null
  /** series key to `#rrggbb` (from `useColor()`); used when `data` is columns without `colors`. */
  colors?: Record<string, string>
  state: CardState
  /** Marks the last, open bucket (dashed, `partial` badge) unless `spec.dashFromX` is already set. */
  partialLast?: boolean
  /** Chart height in CSS px (T26 default 260). */
  height?: number
  /** T26 footer; T30 passes `footerSlot` instead (its `sampled` is a boolean). */
  footer?: CardFooter
  footerSlot?: ReactNode
  chartRef?: Ref<ChartHandle>
  id?: string
}

/**
 * The one place that maps page inputs to T26's `<ChartCard>`; if T26's prop names change, only this
 * file does. Wires charts panics to Sentry on mount (T08), once the WASM has loaded.
 */
export function ChartPanel({
  title,
  subtitle,
  spec,
  data,
  colors,
  state,
  partialLast,
  height,
  footer,
  footerSlot,
  chartRef,
  id,
}: ChartPanelProps) {
  useEffect(() => {
    void wireChartsPanics()
  }, [])

  const chartData = useMemo<ChartData | null>(() => {
    if (!data) return null
    if (data.shape !== 'columns' || data.colors) return data as ChartData
    return {
      ...data,
      colors: Uint32Array.from(data.keys, (k) => rgba(colors?.[k] ?? '#9c9c9c')),
    }
  }, [data, colors])

  const chartSpec = useMemo<ChartSpec>(() => {
    const bucket = spec.x.bucket
    if (!partialLast || spec.dashFromX !== undefined) return spec
    if (bucket !== 'minute' && bucket !== 'hour' && bucket !== 'day' && bucket !== 'week')
      return spec
    return { ...spec, dashFromX: openPeriodStart(bucket) }
  }, [spec, partialLast])

  return (
    <ChartCard
      id={id}
      title={title}
      subtitle={subtitle}
      spec={chartSpec}
      data={chartData}
      state={state}
      height={height}
      footer={footer}
      footerSlot={footerSlot}
      chartRef={chartRef}
    />
  )
}
