import type { AeDimension, Aggregation, Interval } from '@analytics/query-spec'
import { validateGlobalSearch, type GlobalSearch, type RangeKey } from '../../search'

export type ChartKind = 'line' | 'area' | 'bar' | 'table'
export type BreakdownKey = 'none' | AeDimension

/** T18: at most 10 events per query. */
export const MAX_EVENTS = 10

export const MEASURES: readonly Aggregation[] = ['total', 'unique_users']
export const CHARTS: readonly ChartKind[] = ['line', 'area', 'bar', 'table']
export const BREAKDOWNS: readonly BreakdownKey[] = [
  'none',
  'country',
  'region',
  'os',
  'browser',
  'device_type',
  'path',
  'referrer_domain',
  'utm_source',
  'utm_campaign',
]
export const INTERVALS: readonly Interval[] = ['minute', 'hour', 'day', 'week']

/** §4: allowed intervals per range (all within T18's 2,500-bucket limit). */
export const ALLOWED_INTERVALS: Record<RangeKey, readonly Interval[]> = {
  today: ['minute', 'hour'],
  '7d': ['hour', 'day'],
  '30d': ['day', 'week'],
  '90d': ['day', 'week'],
}
export const DEFAULT_INTERVAL: Record<RangeKey, Interval> = {
  today: 'hour',
  '7d': 'day',
  '30d': 'day',
  '90d': 'day',
}

export function intervalAllowed(range: RangeKey, interval: unknown): interval is Interval {
  return ALLOWED_INTERVALS[range].includes(interval as Interval)
}

// ---- `events` param ---------------------------------------------------------------------

/** Names to the URL form: each `encodeURIComponent`-encoded, joined with ",". */
export function encodeEvents(names: readonly string[]): string {
  return names.map((n) => encodeURIComponent(n)).join(',')
}

/**
 * Event names from the `events` search param (same encoding as T29's `hide`).
 *
 * - String form: split on ",", decode each part (undecodable parts are dropped).
 * - Array form: names pass through untouched (a hand-written JSON array link).
 *
 * Empty names and duplicates are dropped; the first 10 are kept. Also accepts numbers/booleans,
 * because the router JSON-parses values (`events=123` arrives as a number).
 */
export function decodeEvents(raw: unknown): string[] {
  const names: string[] = []
  if (Array.isArray(raw)) {
    for (const v of raw) {
      if (typeof v === 'string') names.push(v)
      else if (typeof v === 'number' || typeof v === 'boolean') names.push(String(v))
    }
  } else if (typeof raw === 'string') {
    for (const part of raw.split(',')) {
      try {
        names.push(decodeURIComponent(part))
      } catch {
        // undecodable part: dropped
      }
    }
  } else if (typeof raw === 'number' || typeof raw === 'boolean') {
    names.push(String(raw))
  }
  const out: string[] = []
  const seen = new Set<string>()
  for (const name of names) {
    if (name === '' || seen.has(name)) continue
    seen.add(name)
    out.push(name)
    if (out.length >= MAX_EVENTS) break
  }
  return out
}

// ---- route search -----------------------------------------------------------------------

/**
 * What the URL holds. Every key except `range` is optional: absent = the default. Invalid values
 * are dropped by `validateInsightsSearch`, and the router rewrites the URL from the validated value.
 */
export interface InsightsSearch extends GlobalSearch {
  /** Encoded as `encodeEvents`. */
  events?: string
  measure?: Aggregation
  breakdown?: BreakdownKey
  interval?: Interval
  chart?: ChartKind
}

const oneOf = <T extends string>(list: readonly T[], v: unknown): T | undefined =>
  list.includes(v as T) ? (v as T) : undefined

/**
 * Route `validateSearch` of Insights. Never throws; invalid values fall back to the default.
 * Every key is returned (undefined when absent or invalid): TanStack merges the parent route's raw
 * search params under a child's result, so a key left out here would leak the raw invalid value.
 */
export function validateInsightsSearch(s: Record<string, unknown>): InsightsSearch {
  const base = validateGlobalSearch(s)
  const events = decodeEvents(s?.events)
  return {
    ...base,
    events: events.length ? encodeEvents(events) : undefined,
    measure: oneOf(MEASURES, s?.measure),
    // `property:…` is not accepted in v0: it is not in BREAKDOWNS, so it falls back to `none`.
    breakdown: oneOf(BREAKDOWNS, s?.breakdown),
    interval: intervalAllowed(base.range, s?.interval) ? s.interval : undefined,
    chart: oneOf(CHARTS, s?.chart),
  }
}

/** The search with every default applied. `events` is null until a default can be picked. */
export interface InsightsState {
  range: RangeKey
  events: string[] | null
  measure: Aggregation
  breakdown: BreakdownKey
  interval: Interval
  chart: ChartKind
}

export function resolveSearch(s: InsightsSearch): InsightsState {
  const events = decodeEvents(s.events)
  return {
    range: s.range,
    events: events.length ? events : null,
    measure: s.measure ?? 'total',
    breakdown: s.breakdown ?? 'none',
    interval: intervalAllowed(s.range, s.interval) ? s.interval : DEFAULT_INTERVAL[s.range],
    chart: s.chart ?? 'line',
  }
}

/** §2: the first name that does not start with `$`, else `$page`. Null for an empty list. */
export function defaultEvent(names: readonly string[]): string | null {
  if (names.length === 0) return null
  return names.find((n) => !n.startsWith('$')) ?? '$page'
}

/** §4: when the range changes and the current interval is not allowed, fall back to the default. */
export function intervalForRange(
  range: RangeKey,
  current: Interval | undefined,
): Interval | undefined {
  return intervalAllowed(range, current) ? current : undefined
}
