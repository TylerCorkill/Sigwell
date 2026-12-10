// `<Chart>` with its overlay O (T26): axes, crosshair + tooltip, legend or direct labels, the hidden data table and the
// margin logic. `<ChartCard>` wraps this; pages that want a bare chart use it directly.

import {
  useCallback,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react'
import { Chart } from '../Chart'
import { useChartColumns } from '../context'
import type {
  BackendKind,
  ChartData,
  ChartHandle,
  ChartSpec,
  ChartStatusEvent,
  Layout,
  RendererHandle,
} from '../types'
import { Axes, leftMarginFor, spreadLabels, type DirectLabel } from './Axes'
import { DataTable } from './DataTable'
import { Legend, legendMode, type LegendItem } from './Legend'
import { yToPx } from './hit'
import { textWidth } from './measure'
import { css } from './model'
import { ensureStyles } from './styles'
import { Tooltip } from './Tooltip'

export interface PlotRect {
  x: number
  y: number
  w: number
  h: number
}

export interface OverlayChartProps {
  spec: ChartSpec
  data: ChartData | null
  /** CSS px, default 260 */
  height?: number
  forceBackend?: BackendKind
  onStatus?: (s: ChartStatusEvent) => void
  onRenderer?: (r: RendererHandle | null) => void
  /** `empty`: no axes, tooltip or marks; the card draws a dashed baseline. */
  mode?: 'chart' | 'empty'
  /** The overlay swallows pointer and keyboard input (a scrim is showing): no tooltip. */
  blocked?: boolean
  /** Start with the tooltip pinned at this point / bucket / category index (snapshots, demos). */
  pinnedIndex?: number
  /** Card state layers, drawn over the plot (scrim, text, buttons). */
  stateLayer?: (plot: PlotRect, size: { w: number; h: number }) => ReactNode
  ref?: Ref<ChartHandle>
}

const DEFAULT_MARGINS = { top: 8, right: 8, bottom: 24, left: 48 }

function sameLayout(a: Layout | null, b: Layout): boolean {
  return a !== null && JSON.stringify(a) === JSON.stringify(b)
}

function useSize(ref: { current: HTMLElement | null }): { w: number; h: number } {
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => {
      const r = el.getBoundingClientRect()
      setSize((s) => (s.w === r.width && s.h === r.height ? s : { w: r.width, h: r.height }))
    }
    read()
    if (typeof ResizeObserver !== 'function') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return size
}

/** One legend item per series key (for rects the colour of the series' first rect). */
function legendItems(data: ChartData | null): LegendItem[] {
  if (!data) return []
  if (data.shape === 'columns')
    return data.keys.map((key, i) => ({ key, color: data.colors[i] ?? 0 }))
  const colors: number[] = new Array<number>(data.keys.length).fill(0x9c9c9cff)
  const seen = new Set<number>()
  for (let i = 0; i < data.series.length && seen.size < data.keys.length; i++) {
    const s = data.series[i]!
    if (!seen.has(s)) {
      seen.add(s)
      colors[s] = data.color[i]!
    }
  }
  return data.keys.map((key, i) => ({ key, color: colors[i]! }))
}

export function OverlayChart({
  spec,
  data,
  height = 260,
  forceBackend,
  onStatus,
  onRenderer,
  mode = 'chart',
  blocked = false,
  pinnedIndex,
  stateLayer,
  ref,
}: OverlayChartProps) {
  ensureStyles()
  const id = useId()
  const tableId = `${id}-table`
  const rootRef = useRef<HTMLDivElement>(null)
  const handleRef = useRef<ChartHandle | null>(null)
  const [layout, setLayout] = useState<Layout | null>(null)
  const [status, setStatus] = useState<ChartStatusEvent>({ status: 'loading', backend: null })
  const [left, setLeft] = useState<number>(spec.margins?.left ?? DEFAULT_MARGINS.left)
  const [hiddenState, setHiddenState] = useState<{
    data: ChartData | null
    mask: Uint8Array | null
  }>({
    data,
    mask: null,
  })
  const width = useSize(rootRef).w
  const outerRef = ref

  const setHandle = useCallback(
    (h: ChartHandle | null) => {
      handleRef.current = h
      if (typeof outerRef === 'function') outerRef(h)
      else if (outerRef) (outerRef as { current: ChartHandle | null }).current = h
    },
    [outerRef],
  )

  const tableMode = status.status === 'no-gpu' || status.error === 'renderer crashed'
  const items = useMemo(() => legendItems(data), [data])
  const lmode = mode === 'empty' ? 'none' : legendMode(spec, width, items.length)
  const hidden = hiddenState.data === data ? hiddenState.mask : null

  // Right margin: the widest direct label (max 140 px).
  const autoMargins = !spec.margins && mode === 'chart'
  const right =
    lmode === 'direct'
      ? Math.min(140, Math.ceil(Math.max(0, ...items.map((it) => textWidth(it.key, 12)))) + 8)
      : (spec.margins?.right ?? DEFAULT_MARGINS.right)
  const effective = useMemo<ChartSpec>(
    () =>
      autoMargins
        ? {
            ...spec,
            margins: { top: DEFAULT_MARGINS.top, right, bottom: DEFAULT_MARGINS.bottom, left },
          }
        : spec,
    [spec, autoMargins, right, left],
  )

  const onLayout = useCallback(
    (l: Layout) => {
      setLayout((prev) => (sameLayout(prev, l) ? prev : l))
      if (autoMargins && data) {
        const need = leftMarginFor(effective, l)
        setLeft((cur) => (cur === need ? cur : need))
      }
    },
    [autoMargins, data, effective],
  )

  const toggle = (i: number) => {
    const n = items.length
    const next = new Uint8Array(n)
    if (hidden) next.set(hidden.subarray(0, n))
    next[i] = next[i] ? 0 : 1
    if (next.every((b) => b === 1)) return // at least one series stays visible
    const mask = next.some((b) => b === 1) ? next : null
    setHiddenState({ data, mask })
    handleRef.current?.setHidden(mask)
  }

  const showAxes = mode === 'chart' && !tableMode && data !== null && layout !== null
  const emptyPlot = (size: { w: number; h: number }): PlotRect => ({
    x: left,
    y: DEFAULT_MARGINS.top,
    w: Math.max(0, size.w - left - right),
    h: Math.max(0, size.h - DEFAULT_MARGINS.top - DEFAULT_MARGINS.bottom),
  })

  return (
    <div ref={rootRef} data-overlay-chart="" style={{ position: 'relative' }}>
      {lmode === 'legend' && !tableMode && data && (
        <Legend
          spec={spec}
          items={items}
          hidden={hidden}
          onToggle={toggle}
          onHover={(i) => handleRef.current?.highlight(i)}
        />
      )}
      <Chart
        ref={setHandle}
        spec={effective}
        data={mode === 'empty' ? null : data}
        height={height}
        forceBackend={forceBackend}
        describedBy={tableId}
        onStatus={(s) => {
          setStatus(s)
          onStatus?.(s)
        }}
        onRenderer={onRenderer}
        onLayout={onLayout}
      >
        <OverlayContent
          spec={effective}
          layout={layout}
          tableId={tableId}
          tableMode={tableMode}
          showAxes={showAxes}
          interactive={showAxes && !blocked}
          direct={lmode === 'direct'}
          right={right}
          hidden={hidden}
          handle={handleRef}
          pinnedIndex={pinnedIndex}
          stateLayer={stateLayer}
          fallbackPlot={emptyPlot}
        />
      </Chart>
    </div>
  )
}

/** Everything inside `<Chart>` (reads the data through `ChartDataContext`). */
function OverlayContent({
  spec,
  layout,
  tableId,
  tableMode,
  showAxes,
  interactive,
  direct,
  right,
  hidden,
  handle,
  pinnedIndex,
  stateLayer,
  fallbackPlot,
}: {
  spec: ChartSpec
  layout: Layout | null
  tableId: string
  tableMode: boolean
  showAxes: boolean
  interactive: boolean
  direct: boolean
  right: number
  hidden: Uint8Array | null
  handle: { current: ChartHandle | null }
  pinnedIndex: number | undefined
  stateLayer: OverlayChartProps['stateLayer']
  fallbackPlot: (size: { w: number; h: number }) => PlotRect
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const size = useSize(boxRef)
  const cols = useChartColumns()

  const directLabels = useMemo<DirectLabel[] | null>(() => {
    if (!direct || !layout || !cols) return null
    const log = spec.y.type === 'log'
    const out: DirectLabel[] = []
    for (let s = 0; s < cols.y.length; s++) {
      if (hidden?.[s]) continue
      const ys = cols.y[s]!
      let i = ys.length - 1
      while (i >= 0 && !Number.isFinite(ys[i]!)) i--
      if (i < 0) continue
      out.push({
        text: cols.keys[s] ?? String(s),
        y: yToPx(layout, ys[i]!, log),
        color: css(cols.colors[s] ?? 0),
      })
    }
    return spreadLabels(out)
  }, [direct, layout, cols, hidden, spec.y.type])

  const plot = layout?.plot ?? fallbackPlot(size)
  return (
    <div ref={boxRef} style={{ position: 'absolute', inset: 0 }}>
      <DataTable spec={spec} id={tableId} visible={tableMode} />
      {showAxes && layout && size.w > 0 && (
        <Axes
          spec={spec}
          layout={layout}
          width={size.w}
          height={size.h}
          direct={directLabels}
          rightMargin={right}
        />
      )}
      {interactive && layout && size.w > 0 && (
        <Tooltip
          spec={spec}
          layout={layout}
          width={size.w}
          height={size.h}
          hidden={hidden}
          handle={handle}
          pinnedIndex={pinnedIndex}
        />
      )}
      {/* In table mode the table fills the box, so states (message, Retry, Reconnect) cover the whole box. */}
      {stateLayer?.(tableMode ? { x: 0, y: 0, w: size.w, h: size.h } : plot, size)}
    </div>
  )
}
