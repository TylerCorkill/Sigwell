import { useMemo } from 'react'
import type { InsightsQuery, InsightsResult } from '@analytics/query-spec'
import { barsFromSeries, type ChartSpec } from '@analytics/charts'
import type { RangeKey } from '../../search'
import { ApiError } from '../../api/http'
import { OTHER_COLOR, useColor } from '../../theme'
import { Card } from '../../ui/Card'
import { ChartPanel, type ChartPanelState, type PanelData } from '../../ui/ChartPanel'
import { ErrorBox } from '../../ui/ErrorBox'
import { QueryFooter } from '../../ui/QueryFooter'
import { Spinner } from '../../ui/Spinner'
import {
  INTERVAL_MS,
  RANGE_LABEL,
  VALUE_EXPR,
  barMode,
  isEmptyResult,
  resultSubtitle,
  resultTitle,
} from './buildQuery'
import { queryErrorMessage } from './errors'
import { ResultsTable } from './ResultsTable'
import type { BreakdownKey, ChartKind } from './search'

/** A finished result with the spec and range it answers (the card keeps showing it while the next loads). */
export interface ShownResult {
  spec: InsightsQuery
  range: RangeKey
  result: InsightsResult
  /** `dataUpdatedAt` of the query that produced it. */
  updatedAt: number
}

export type ResultPhase = 'loading' | 'error' | 'success'

export interface ResultCardProps {
  chart: ChartKind
  /** The spec being fetched now (title when nothing has been shown yet). */
  spec: InsightsQuery | null
  range: RangeKey
  shown: ShownResult | null
  phase: ResultPhase
  error: unknown
  onRetry: () => void
  onOpenDetails: () => void
}

const HEIGHT = 330
const hasData = (s: ShownResult | null): s is ShownResult => s !== null

export function ResultCard({
  chart,
  spec,
  range,
  shown,
  phase,
  error,
  onRetry,
  onOpenDetails,
}: ResultCardProps) {
  const color = useColor()
  // Presentation follows what is on screen, not what is loading.
  const q = shown?.spec ?? spec
  const shownRange = shown?.range ?? range
  const series = shown?.result.series ?? []
  const scope = q && q.breakdown !== 'none' ? q.breakdown : 'event'
  const colorOf = (label: string) => (label === '(none)' ? OTHER_COLOR : color(label, scope))

  const title = q ? resultTitle(q) : 'Insights'
  const subtitle = q ? resultSubtitle(chart, shownRange, q) : undefined

  const empty = phase === 'success' && hasData(shown) && isEmptyResult(series)
  const message = phase === 'error' ? queryErrorMessage(error) : ''

  const colors = useMemo(
    () => Object.fromEntries(series.map((s) => [s.label, colorOf(s.label)])),
    // colorOf depends on the persisted colour map; series labels fully determine its output here
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shown?.result, scope],
  )

  const chartSpec = useMemo<ChartSpec>(() => {
    if (!q || chart === 'table') {
      return { kind: 'line', x: { type: 'time' }, y: { type: 'linear', min: 0 }, ariaLabel: title }
    }
    const x = { type: 'time' as const, bucket: q.interval }
    const common = { x, y: { type: 'linear' as const, min: 0 }, yFormat: 'count' as const }
    const ariaLabel = resultTitle(q)
    if (chart === 'bar') {
      return { ...common, kind: barMode(q) === 'stacked' ? 'stacked_bar' : 'bar', ariaLabel }
    }
    return { ...common, kind: chart, ariaLabel }
  }, [q, chart, title])

  const data = useMemo<PanelData | null>(() => {
    if (!shown || !q || chart === 'table') return null
    const { timestamps, series: ss } = shown.result
    if (ss.length === 0) return null
    if (chart === 'bar') {
      return barsFromSeries({
        timestamps,
        intervalMs: INTERVAL_MS[q.interval],
        series: ss.map((s) => ({ key: s.label, data: s.data })),
        colorFor: (k) => colors[k] ?? OTHER_COLOR,
        mode: barMode(q),
      })
    }
    return {
      shape: 'columns',
      x: Float64Array.from(timestamps, (t) => t * 1000),
      y: ss.map((s) => Float32Array.from(s.data)),
      keys: ss.map((s) => s.label),
    }
  }, [shown, q, chart, colors])

  const state: ChartPanelState =
    phase === 'loading'
      ? { kind: 'loading' }
      : phase === 'error'
        ? { kind: 'error', message }
        : empty && q
          ? { kind: 'empty', event: q.events.join(', '), rangeLabel: RANGE_LABEL[shownRange] }
          : { kind: 'ready' }

  const footer = hasData(shown) ? (
    <QueryFooter
      meta={shown.result.meta}
      valueExpr={shown.result.meta.engine === 'ae' ? VALUE_EXPR[shown.spec.aggregation] : null}
      updatedAt={shown.updatedAt}
      onClick={onOpenDetails}
    />
  ) : null

  const table =
    hasData(shown) && !empty ? (
      <ResultsTable
        title={title}
        series={series}
        measure={shown.spec.aggregation}
        breakdown={shown.spec.breakdown as BreakdownKey}
        interval={shown.spec.interval}
        range={shown.range}
        colorOf={colorOf}
      />
    ) : null

  if (chart === 'table') {
    return (
      <Card title={title} sub={subtitle} footer={undefined}>
        <div data-testid="table-body">
          {phase === 'error' ? (
            <div className="mb-3">
              <ErrorBox title="Query failed" error={asError(error, message)} onRetry={onRetry} />
            </div>
          ) : null}
          {empty && q ? (
            <div
              role="status"
              className="flex h-[330px] items-center justify-center rounded-lg bg-[#f7f7f5] text-[13px] font-semibold text-muted"
            >
              No {q.events.join(', ')} events in {RANGE_LABEL[shownRange]}
            </div>
          ) : table ? (
            <div className="relative">
              <div className={phase === 'loading' ? 'opacity-50' : ''}>{table}</div>
              {phase === 'loading' ? (
                <div className="absolute inset-0 flex items-center justify-center">
                  <Spinner size={24} />
                </div>
              ) : null}
            </div>
          ) : phase === 'loading' ? (
            <div className="flex h-[330px] items-center justify-center">
              <Spinner size={24} />
            </div>
          ) : null}
        </div>
        {footer}
      </Card>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <ChartPanel
        id="insights"
        title={title}
        subtitle={subtitle}
        spec={chartSpec}
        data={data}
        colors={colors}
        state={state}
        partialLast
        chartLegend
        keepData
        onRetry={onRetry}
        height={HEIGHT}
        footerSlot={footer}
      />
      {table ? (
        <Card>
          <div className={phase === 'loading' ? 'opacity-50' : ''}>{table}</div>
        </Card>
      ) : null}
    </div>
  )
}

function asError(e: unknown, message: string): Error {
  return e instanceof ApiError
    ? new ApiError({ status: e.status, code: e.code, message, requestId: e.requestId })
    : new Error(message)
}
