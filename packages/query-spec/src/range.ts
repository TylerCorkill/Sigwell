import type { InsightsQuery, Interval } from './types'

export const DAY_MS = 86_400_000
export const WEEK_MS = 604_800_000
/** 1970-01-05 was a Monday: 4 days after the epoch. */
export const WEEK_OFFSET_MS = 345_600_000

export const BUCKET_MS: Record<Interval, number> = {
  minute: 60_000,
  hour: 3_600_000,
  day: DAY_MS,
  week: WEEK_MS,
}

export interface ResolvedRange {
  startMs: number
  endMs: number
  bucketMs: number
}

const mod = (a: number, b: number) => ((a % b) + b) % b

/** Start of the bucket containing `t` (weeks start Monday 00:00 UTC). */
export function floorBucket(t: number, interval: Interval): number {
  if (interval === 'week') return t - mod(t - WEEK_OFFSET_MS, WEEK_MS)
  return t - mod(t, BUCKET_MS[interval])
}

export function resolveRange(
  q: Pick<InsightsQuery, 'interval' | 'range'>,
  nowMs: number,
): ResolvedRange {
  const bucketMs = BUCKET_MS[q.interval]
  const rangeStart =
    q.range.lastDays === 0 ? nowMs - mod(nowMs, DAY_MS) : nowMs - q.range.lastDays * DAY_MS
  return {
    startMs: floorBucket(rangeStart, q.interval),
    endMs: floorBucket(nowMs, q.interval) + bucketMs,
    bucketMs,
  }
}
