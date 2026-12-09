// Query spec types. Copied from app/src/api/types.ts (the throwaway prototype keeps its own copy)
// with the Breakdown and QueryMeta changes from ticket T18.

/** AE blob dimensions usable as a breakdown in v0 (doc 07 §4 layout v1). */
export type AeDimension =
  | 'path'
  | 'referrer_domain'
  | 'country'
  | 'region'
  | 'os'
  | 'browser'
  | 'device_type'
  | 'utm_source'
  | 'utm_campaign'
/** `property:<key>` = a customer property. v0 always rejects it (needs DuckDB or a promoted slot, T41). */
export type Breakdown = 'none' | AeDimension | `property:${string}`
export type Interval = 'minute' | 'hour' | 'day' | 'week'
export type Aggregation = 'total' | 'unique_users'

export interface DateRange {
  /** Days back from now. 0 means "today so far" (UTC). */
  lastDays: number
}

export interface InsightsQuery {
  kind: 'insights'
  /** 1..10 stored event names, e.g. "signed_up", "$page". */
  events: string[]
  aggregation: Aggregation
  breakdown: Breakdown
  interval: Interval
  range: DateRange
}

export interface FunnelQuery {
  kind: 'funnel'
  steps: string[]
  conversionWindowDays: number
  breakdown: Breakdown
  range: DateRange
}

export interface RetentionQuery {
  kind: 'retention'
  startEvent: string
  returnEvent: string
  period: 'day' | 'week'
  cohorts: number
}

export type QueryEngine = 'ae' | 'do_rollup' | 'duckdb'

export interface QueryMeta {
  engine: QueryEngine
  /** True if any AE row had _sample_interval > 1. */
  sampled: boolean
  /** Worker-measured wall time. */
  latencyMs: number
  cached: boolean
  /** AE "rows" from the SQL API; null for DO. */
  rowsRead: number | null
  /** The exact SQL sent (DO: a one-line description, see T19). */
  sql: string
}

export interface Series {
  label: string
  data: number[]
}

export interface InsightsResult {
  /** Unix seconds, bucket starts. */
  timestamps: number[]
  series: Series[]
  meta: QueryMeta
}

export interface FunnelStep {
  event: string
  count: number
  medianSecondsFromPrev: number | null
}

export interface FunnelResult {
  steps: FunnelStep[]
  byBreakdown?: { label: string; counts: number[] }[]
  meta: QueryMeta
}

export interface RetentionResult {
  cohorts: { start: number; size: number; values: number[] }[]
  meta: QueryMeta
}
