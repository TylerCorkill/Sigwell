import { memo, useMemo } from 'react'
import type { ChartSpec, RectsData } from '@analytics/charts'
import type { InsightsQuery, Series } from '@analytics/query-spec'
import { useInsights } from '../../api/hooks'
import { rangeToLastDays, type RangeKey } from '../../search'
import { OTHER_COLOR, useColor } from '../../theme'
import { ChartPanel, rgba } from '../../ui/ChartPanel'
import { INTERVAL_TITLE, RANGE_LABEL, intervalFor } from './periods'

const BUCKET_MS = { minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 604_800_000 }
export const TOP_COUNTRIES = 5

export function countryQuery(range: RangeKey, event: string): InsightsQuery {
  return {
    kind: 'insights',
    events: [event],
    aggregation: 'total',
    breakdown: 'country',
    interval: range === '30d' || range === '90d' ? 'week' : intervalFor(range),
    range: { lastDays: rangeToLastDays(range) },
  }
}

/** The first 5 countries as returned (T18 orders them by volume) plus `Other` = the rest and T18's own `Other`. */
export function foldCountries(series: Series[], keep = TOP_COUNTRIES): Series[] {
  const named = series.filter((s) => s.label !== 'Other')
  const top = named.slice(0, keep)
  const rest = [...named.slice(keep), ...series.filter((s) => s.label === 'Other')]
  if (rest.length === 0) return top
  const n = series[0]?.data.length ?? 0
  const other = Array.from({ length: n }, (_, i) => rest.reduce((a, s) => a + (s.data[i] ?? 0), 0))
  return [...top, { label: 'Other', data: other }]
}

/**
 * Stacking offsets are computed here (doc 09 §4.1: the query does the maths, the renderer draws):
 * per bucket `y0` = sum of the previous series, `y1 = y0 + value`; bar width is 70 % of the bucket,
 * centred. Zero values make no rect.
 */
export function stackRects(
  timestamps: number[],
  bucketMs: number,
  series: Series[],
  colorOf: (key: string) => string,
): RectsData {
  const cap = timestamps.length * series.length
  const x0 = new Float64Array(cap)
  const x1 = new Float64Array(cap)
  const y0 = new Float32Array(cap)
  const y1 = new Float32Array(cap)
  const color = new Uint32Array(cap)
  const idx = new Uint16Array(cap)
  const below = new Float64Array(timestamps.length)
  let n = 0
  series.forEach((s, si) => {
    const c = rgba(colorOf(s.label))
    timestamps.forEach((t, i) => {
      const v = s.data[i] ?? 0
      if (!(v > 0)) return
      const left = t * 1000 + bucketMs * 0.15
      x0[n] = left
      x1[n] = left + bucketMs * 0.7
      y0[n] = below[i]!
      y1[n] = below[i]! + v
      color[n] = c
      idx[n] = si
      below[i] = below[i]! + v
      n++
    })
  })
  return {
    shape: 'rects',
    x0: x0.slice(0, n),
    x1: x1.slice(0, n),
    y0: y0.slice(0, n),
    y1: y1.slice(0, n),
    color: color.slice(0, n),
    series: idx.slice(0, n),
    keys: series.map((s) => s.label),
  }
}

/** Card #2: stacked bar by country (T28 §5). Mounted only once the event list has loaded. */
export const CountryCard = memo(function CountryCard({
  projectId,
  range,
  event,
}: {
  projectId: string
  range: RangeKey
  event: string
}) {
  const color = useColor()
  const spec0 = countryQuery(range, event)
  const q = useInsights(projectId, spec0)
  const interval = spec0.interval
  const rangeLabel = RANGE_LABEL[range]
  const result = q.data

  const view = useMemo(() => {
    if (!result) return null
    const series = foldCountries(result.series)
    const colorOf = (k: string) => (k === 'Other' ? OTHER_COLOR : color(k, 'country'))
    const data = stackRects(result.timestamps, BUCKET_MS[interval], series, colorOf)
    const colors = Object.fromEntries(series.map((s) => [s.label, colorOf(s.label)]))
    const empty = series.every((s) => s.data.every((v) => v === 0))
    return { data, colors, empty }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result, interval])

  const spec: ChartSpec = useMemo(
    () => ({
      kind: 'stacked_bar',
      x: { type: 'time', bucket: interval === 'minute' ? 'minute' : interval },
      y: { type: 'linear', min: 0 },
      yFormat: 'count',
      ariaLabel: `${event} by country, ${INTERVAL_TITLE[interval].toLowerCase()} stacked bars over ${rangeLabel}`,
    }),
    [event, interval, rangeLabel],
  )

  return (
    <ChartPanel
      rootProps={{ 'data-testid': 'country-tile' }}
      title={`${event} by country`}
      subtitle={`${INTERVAL_TITLE[interval]} · stacked bar`}
      spec={spec}
      data={view?.data ?? null}
      colors={view?.colors ?? {}}
      legend="square"
      height={250}
      state={
        q.isPending
          ? { kind: 'loading' }
          : !result || !view
            ? { kind: 'error', message: q.error?.message ?? "Couldn't load this chart" }
            : view.empty
              ? { kind: 'empty', event, rangeLabel }
              : { kind: 'ready' }
      }
      sampled={result?.meta.sampled ?? false}
      partialLast
      meta={result?.meta}
      onRetry={() => void q.refetch()}
    />
  )
})
