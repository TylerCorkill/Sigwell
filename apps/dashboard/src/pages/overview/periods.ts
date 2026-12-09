import type { Interval } from '@analytics/query-spec'
import type { RangeKey } from '../../search'

export const DAY_SEC = 86_400
const BUCKET_MS: Record<Interval, number> = {
  minute: 60_000,
  hour: 3_600_000,
  day: 86_400_000,
  week: 604_800_000,
}
/** 1970-01-05 was a Monday. */
const WEEK_OFFSET_MS = 345_600_000
const mod = (a: number, b: number) => ((a % b) + b) % b

/** Same rule as T18 `floorBucket` (query-spec); copied so the dashboard bundle skips the query compiler. */
export function floorBucket(t: number, interval: Interval): number {
  if (interval === 'week') return t - mod(t - WEEK_OFFSET_MS, BUCKET_MS.week)
  return t - mod(t, BUCKET_MS[interval])
}

export const RANGE_DAYS: Record<RangeKey, number> = { today: 0, '7d': 7, '30d': 30, '90d': 90 }

/** "today" / "7 days" / "30 days" / "90 days" */
export const RANGE_LABEL: Record<RangeKey, string> = {
  today: 'today',
  '7d': '7 days',
  '30d': '30 days',
  '90d': '90 days',
}

/** Bucket size per range (T28 §3.2). */
export function intervalFor(range: RangeKey): Interval {
  return range === 'today' ? 'hour' : range === '90d' ? 'week' : 'day'
}

export const INTERVAL_TITLE: Record<Interval, string> = {
  minute: 'Per-minute',
  hour: 'Hourly',
  day: 'Daily',
  week: 'Weekly',
}

/** `lastDays` of query A: twice the range, so the previous period comes with it. */
export function doubledLastDays(range: RangeKey): number {
  return range === 'today' ? 0 : 2 * RANGE_DAYS[range]
}

/** Start (unix seconds) of the bucket that holds `now - N days`: the current period begins here. */
export function cutSec(nowMs: number, range: RangeKey, interval: Interval): number {
  if (range === 'today') return Math.floor(floorBucket(nowMs, 'day') / 1000)
  const t = nowMs - RANGE_DAYS[range] * DAY_SEC * 1000
  return Math.floor(floorBucket(t, interval) / 1000)
}

/**
 * Splits a zero-filled series by bucket START timestamp: buckets with `ts >= cutSec` are the current
 * period (k buckets, the last one partial); the previous period is the k buckets immediately before
 * the cut (fewer if the range start comes first). Buckets are found by timestamp, never by index.
 */
export function splitPeriods(
  timestamps: number[],
  values: number[],
  cut: number,
): { current: number[]; previous: number[] } {
  const current: number[] = []
  const before: number[] = []
  const n = Math.min(timestamps.length, values.length)
  for (let i = 0; i < n; i++) {
    const ts = timestamps[i]!
    const v = values[i] ?? 0
    if (ts >= cut) current.push(v)
    else before.push(v)
  }
  const k = current.length
  return { current, previous: k === 0 ? [] : before.slice(Math.max(0, before.length - k)) }
}

export const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)

export type DeltaView =
  { kind: 'pct'; pct: number; up: boolean } | { kind: 'new' } | { kind: 'none' }

/** previous > 0: signed percentage; previous 0 and current > 0: "new"; otherwise nothing to show. */
export function deltaView(current: number, previous: number | null): DeltaView {
  if (previous === null) return { kind: 'none' }
  if (previous > 0) {
    const pct = ((current - previous) / previous) * 100
    return { kind: 'pct', pct: Math.abs(pct), up: pct >= 0 }
  }
  return current > 0 ? { kind: 'new' } : { kind: 'none' }
}

/** Value of the bucket that starts exactly at `ts`, or null when the series has no such bucket. */
export function valueAt(timestamps: number[], values: number[], ts: number): number | null {
  const i = timestamps.indexOf(ts)
  return i < 0 ? null : (values[i] ?? 0)
}

/** Yesterday 00:00 UTC (unix seconds). */
export function yesterdaySec(nowMs: number): number {
  return Math.floor(floorBucket(nowMs, 'day') / 1000) - DAY_SEC
}

export function weekdayShort(sec: number): string {
  return new Date(sec * 1000).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })
}
