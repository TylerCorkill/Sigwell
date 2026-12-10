import { useEffect, useMemo } from 'react'
import {
  ChartCard,
  openPeriodStart,
  type CardFooter,
  type CardState,
  type ChartData,
  type ChartSpec,
  type OpenInterval,
} from '@analytics/charts'
import type { QueryMeta } from '@analytics/query-spec'
import { wireChartsPanics } from './chartsObservability'
import { rgba, type ChartPanelProps } from './ChartPanel'

const OPEN: Record<string, OpenInterval> = {
  minute: 'minute',
  hour: 'hour',
  day: 'day',
  week: 'week',
}

function footerFor(meta: QueryMeta): CardFooter {
  const base = {
    latencyMs: meta.latencyMs,
    cacheLabel: meta.cached ? 'Cache hit' : 'Cache miss',
    sampled: meta.sampled ? ({ days: 0, of: 0 } as const) : (false as const),
    sampledLabel: 'Sampled',
  }
  if (meta.engine === 'do_rollup') {
    return { ...base, engine: 'do', engineLabel: 'Durable Object rollups' }
  }
  if (meta.engine === 'duckdb') return { ...base, engine: 'duckdb' }
  return { ...base, engine: 'ae', detail: 'SUM(_sample_interval × double4)' }
}

/**
 * The dashboard's only chart wrapper: maps a page's data + query state onto T26's `ChartCard`
 * (so a prop rename in `packages/charts` only touches this file). Also wires charts panics to
 * Sentry once the WASM has loaded. T30 reuses it.
 */
export default function ChartPanelImpl(p: ChartPanelProps) {
  useEffect(() => {
    void wireChartsPanics()
  }, [])

  const spec = useMemo<ChartSpec>(() => {
    const bucket = p.spec.x.bucket
    const open = bucket && p.partialLast ? OPEN[bucket] : undefined
    return {
      ...p.spec,
      ...(p.chartLegend ? {} : { legend: 'none' as const }), // the legend lives in the card header (below)
      ...(open ? { dashFromX: openPeriodStart(open) } : {}),
    }
    // `openPeriodStart` reads the clock: recompute only when the inputs change.
  }, [p.spec, p.partialLast, p.chartLegend])

  const data = useMemo<ChartData | null>(() => {
    const d = p.data
    if (!d) return null
    if (d.shape !== 'columns' || d.colors) return d as ChartData
    return { ...d, colors: Uint32Array.from(d.keys, (k) => rgba(p.colors[k] ?? '#9c9c9c')) }
  }, [p.data, p.colors])

  const state: CardState =
    p.state.kind === 'loading'
      ? { kind: 'loading' }
      : p.state.kind === 'error'
        ? { kind: 'error', message: p.state.message, onRetry: p.onRetry }
        : p.state.kind === 'empty'
          ? {
              kind: 'empty',
              event: p.state.event,
              rangeLabel: p.state.rangeLabel,
              text: p.state.text,
            }
          : { kind: 'ready' }

  const showData = !!p.keepData || p.state.kind === 'ready' || p.state.kind === 'empty'
  const footer = p.meta && showData ? footerFor(p.meta) : undefined
  const sampledOn = p.sampled && footer ? { ...footer, sampled: { days: 0, of: 0 } } : footer

  const keys = Object.keys(p.colors)
  const legend =
    !p.chartLegend && keys.length > 0 && showData ? (
      <ul
        aria-label="Legend"
        className="m-0 flex list-none flex-wrap justify-end gap-x-3 gap-y-1 p-0"
      >
        {keys.map((k) => (
          <li key={k} className="flex items-center gap-1.5 text-xs text-ink">
            <span
              aria-hidden="true"
              style={{
                background: p.colors[k],
                width: p.legend === 'square' ? 10 : 12,
                height: p.legend === 'square' ? 10 : 3,
                borderRadius: p.legend === 'square' ? 2 : 1.5,
                display: 'inline-block',
              }}
            />
            <span className={p.monoLegend ? 'font-mono' : ''}>{k}</span>
          </li>
        ))}
      </ul>
    ) : null

  return (
    <ChartCard
      title={p.title}
      subtitle={p.subtitle}
      spec={spec}
      id={p.id}
      chartRef={p.chartRef}
      footerSlot={showData ? p.footerSlot : undefined}
      data={showData ? data : null}
      height={p.height}
      state={state}
      footer={sampledOn}
      actions={legend}
    />
  )
}
