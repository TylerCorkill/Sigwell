// "Open period" helper (T26): the page sets `spec.dashFromX = openPeriodStart(interval)` so the last, unfinished bucket
// draws dashed. UTC, weeks start on Monday.

import { floorBucket } from '../overlay/format'

export type OpenInterval = 'minute' | 'hour' | 'day' | 'week'

/** Epoch ms of the UTC start of the bucket that contains `now`. */
export function openPeriodStart(interval: OpenInterval, now: number = Date.now()): number {
  return floorBucket(now, interval)
}
