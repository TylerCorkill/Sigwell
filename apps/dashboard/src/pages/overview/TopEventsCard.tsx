import { memo, useMemo } from 'react'
import type { ChartData, ChartSpec } from '@analytics/charts'
import type { InsightsQuery } from '@analytics/query-spec'
import { useInsights } from '../../api/hooks'
import { rangeToLastDays, type RangeKey } from '../../search'
import { useColor } from '../../theme'
import { ChartPanel, rgba } from '../../ui/ChartPanel'
import { DAY_SEC, INTERVAL_TITLE, RANGE_LABEL, intervalFor } from './periods'

export function trendQuery(range: RangeKey, events: string[]): InsightsQuery {
  return {
    kind: 'insights',
    events,
    aggregation: 'total',
    breakdown: 'none',
    interval: intervalFor(range),
    range: { lastDays: rangeToLastDays(range) },
  }
}

/** Raw sum, over all series, of the buckets that start on today (UTC); the T32 machine read. */
export function todayTotal(
  timestamps: number[],
  series: { data: number[] }[],
  start: number,
): number {
  let total = 0
  timestamps.forEach((ts, i) => {
    if (ts >= start && ts < start + DAY_SEC) for (const s of series) total += s.data[i] ?? 0
  })
  return total
}

/** Card #1: top events as a trend line (T28 §4). Mounted only once the event list has loaded. */
export const TopEventsCard = memo(function TopEventsCard({
  projectId,
  range,
  events,
  title,
  todaySec,
}: {
  projectId: string
  range: RangeKey
  events: string[]
  title: string
  /** Today 00:00 UTC (unix seconds); changes once a day, so the memo holds. */
  todaySec: number
}) {
  const color = useColor()
  const q = useInsights(projectId, trendQuery(range, events))
  const interval = intervalFor(range)
  const rangeLabel = RANGE_LABEL[range]
  const result = q.data

  const view = useMemo(() => {
    if (!result) return null
    const labels = result.series.map((s) => s.label)
    const data: ChartData = {
      shape: 'columns',
      x: Float64Array.from(result.timestamps, (t) => t * 1000),
      y: result.series.map((s) => Float32Array.from(s.data)),
      keys: labels,
      colors: Uint32Array.from(labels, (l) => rgba(color(l, 'event'))),
    }
    const colors = Object.fromEntries(labels.map((l) => [l, color(l, 'event')]))
    const empty = result.series.every((s) => s.data.every((v) => v === 0))
    return { data, colors, labels, empty }
    // `color` is stable per project (persisted map), a new function identity must not rebuild data
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result])

  const names = (view?.labels ?? events).join(', ')
  const spec: ChartSpec = useMemo(
    () => ({
      kind: 'line',
      x: { type: 'time', bucket: interval === 'minute' ? 'minute' : interval },
      y: { type: 'linear', min: 0 },
      yFormat: 'count',
      ariaLabel: `${INTERVAL_TITLE[interval]} totals of ${names} over ${rangeLabel}`,
    }),
    [interval, names, rangeLabel],
  )

  const rootProps = {
    'data-testid': 'trend-tile',
    'data-today-total': result
      ? String(todayTotal(result.timestamps, result.series, todaySec))
      : undefined,
  }

  return (
    <ChartPanel
      rootProps={rootProps}
      title={title}
      subtitle={`${INTERVAL_TITLE[interval]} totals · ${rangeLabel}`}
      spec={spec}
      data={view?.data ?? null}
      colors={view?.colors ?? {}}
      legend="line"
      monoLegend
      height={270}
      state={
        q.isPending
          ? { kind: 'loading' }
          : !result || !view
            ? { kind: 'error', message: q.error?.message ?? "Couldn't load this chart" }
            : view.empty
              ? {
                  kind: 'empty',
                  event: events.join(', '),
                  rangeLabel,
                  text: 'No events in this range', // T28 §4
                }
              : { kind: 'ready' }
      }
      sampled={result?.meta.sampled ?? false}
      partialLast
      meta={result?.meta}
      onRetry={() => void q.refetch()}
    />
  )
})
