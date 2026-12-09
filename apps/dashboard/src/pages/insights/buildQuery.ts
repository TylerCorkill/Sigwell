import type { AeDimension, Aggregation, InsightsQuery, Interval } from '@analytics/query-spec'
import { rangeToLastDays, type RangeKey } from '../../search'
import type { BreakdownKey, ChartKind } from './search'

export { rangeToLastDays }

export const BREAKDOWN_LABEL: Record<BreakdownKey, string> = {
  none: 'None',
  country: 'Country',
  region: 'Region',
  os: 'OS',
  browser: 'Browser',
  device_type: 'Device type',
  path: 'Path',
  referrer_domain: 'Referrer',
  utm_source: 'UTM source',
  utm_campaign: 'UTM campaign',
}

export const INTERVAL_LABEL: Record<Interval, string> = {
  minute: 'Minute',
  hour: 'Hour',
  day: 'Day',
  week: 'Week',
}
const INTERVAL_PERIOD: Record<Interval, string> = {
  minute: 'Per minute',
  hour: 'Hourly',
  day: 'Daily',
  week: 'Weekly',
}
export const INTERVAL_MS: Record<Interval, number> = {
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 604_800_000,
}

/** Same labels as the Overview (T28 §3). */
export const RANGE_LABEL: Record<RangeKey, string> = {
  today: 'today',
  '7d': '7 days',
  '30d': '30 days',
  '90d': '90 days',
}

export const MEASURE_LABEL: Record<Aggregation, string> = {
  total: 'Total',
  unique_users: 'Unique users',
}

export interface QueryInput {
  events: string[]
  measure: Aggregation
  breakdown: BreakdownKey
  interval: Interval
  range: RangeKey
}

/** §5. A breakdown uses the first event only (several events x up to 11 values would be 110 series). */
export function buildQuery(s: QueryInput): InsightsQuery {
  return {
    kind: 'insights',
    events: s.breakdown === 'none' ? s.events : [s.events[0]!],
    aggregation: s.measure,
    breakdown: s.breakdown as 'none' | AeDimension,
    interval: s.interval,
    range: { lastDays: rangeToLastDays(s.range) },
  }
}

export function resultTitle(
  q: Pick<InsightsQuery, 'events' | 'aggregation' | 'breakdown'>,
): string {
  const by = q.breakdown === 'none' ? '' : ` by ${BREAKDOWN_LABEL[q.breakdown as BreakdownKey]}`
  return `${MEASURE_LABEL[q.aggregation]} of ${q.events.join(', ')}${by}`
}

/** `bar` stacks parts of one total; several events and unique users (not additive) are grouped. */
export function barMode(
  q: Pick<InsightsQuery, 'aggregation' | 'breakdown'>,
): 'stacked' | 'grouped' {
  return q.breakdown !== 'none' && q.aggregation === 'total' ? 'stacked' : 'grouped'
}

export function chartDescription(
  chart: ChartKind,
  q: Pick<InsightsQuery, 'aggregation' | 'breakdown'>,
): string {
  switch (chart) {
    case 'line':
      return 'trend line'
    case 'area':
      return 'area chart'
    case 'bar':
      return barMode(q) === 'stacked' ? 'stacked bar' : 'grouped bars'
    case 'table':
      return 'table'
  }
}

export function resultSubtitle(
  chart: ChartKind,
  range: RangeKey,
  q: Pick<InsightsQuery, 'interval' | 'aggregation' | 'breakdown'>,
): string {
  return `${INTERVAL_PERIOD[q.interval]} · ${RANGE_LABEL[range]} · ${chartDescription(chart, q)}`
}

/** Value expression shown in the footer and the engine banner. */
export const VALUE_EXPR: Record<Aggregation, string> = {
  total: 'SUM(_sample_interval × double4)',
  unique_users: 'COUNT(DISTINCT user hash)',
}

export interface SeriesTotals {
  label: string
  data: number[]
  total: number
  /** Average of the complete buckets (all but the last, open one); null without any. */
  perInterval: number | null
}

export function seriesTotals(series: { label: string; data: number[] }[]): SeriesTotals[] {
  return series.map((s) => {
    const total = s.data.reduce((a, b) => a + b, 0)
    const complete = s.data.slice(0, -1)
    const perInterval = complete.length
      ? complete.reduce((a, b) => a + b, 0) / complete.length
      : null
    return { label: s.label, data: s.data, total, perInterval }
  })
}

/** True when there is nothing to draw: no series, or every value is 0. */
export function isEmptyResult(series: { data: number[] }[]): boolean {
  return series.every((s) => s.data.every((v) => v === 0))
}

export const isTailLabel = (label: string) => label === 'Other' || label === '(none)'
