import { describe, expect, it } from 'vitest'
import {
  cutSec,
  deltaView,
  doubledLastDays,
  floorBucket,
  intervalFor,
  splitPeriods,
  sum,
  valueAt,
  weekdayShort,
  yesterdaySec,
} from './periods'

const DAY = 86_400
// Tue 2026-12-08 15:04:03 UTC
const NOW = Date.UTC(2026, 11, 8, 15, 4, 3)
const TODAY = Math.floor(floorBucket(NOW, 'day') / 1000)

/** Zero-filled day buckets from `start` to today inclusive, value = day index + 1. */
function days(startOffset: number) {
  const timestamps: number[] = []
  for (let d = startOffset; d <= 0; d++) timestamps.push(TODAY + d * DAY)
  return { timestamps, values: timestamps.map((_, i) => i + 1) }
}

describe('intervals and doubled ranges', () => {
  it('maps range to interval and to twice the days', () => {
    expect(intervalFor('today')).toBe('hour')
    expect(intervalFor('7d')).toBe('day')
    expect(intervalFor('30d')).toBe('day')
    expect(intervalFor('90d')).toBe('week')
    expect(doubledLastDays('today')).toBe(0)
    expect(doubledLastDays('7d')).toBe(14)
    expect(doubledLastDays('30d')).toBe(60)
    expect(doubledLastDays('90d')).toBe(180)
  })
})

describe('splitPeriods', () => {
  it('splits a 2N-day series into the current and previous N+1 buckets by timestamp', () => {
    // T18 for lastDays 14: buckets from (now - 14 d) to today = 15 buckets
    const { timestamps, values } = days(-14)
    const cut = cutSec(NOW, '7d', 'day') // day of now - 7 d
    expect(cut).toBe(TODAY - 7 * DAY)
    const { current, previous } = splitPeriods(timestamps, values, cut)
    expect(current).toHaveLength(8) // 7 full days + today (partial)
    expect(previous).toHaveLength(7) // only 7 exist before the cut
    expect(current).toEqual(values.slice(7))
    expect(previous).toEqual(values.slice(0, 7))
  })

  it('takes the k buckets right before the cut when more exist', () => {
    const { timestamps, values } = days(-70)
    const cut = cutSec(NOW, '30d', 'day')
    const { current, previous } = splitPeriods(timestamps, values, cut)
    expect(current).toHaveLength(31)
    expect(previous).toHaveLength(31)
    expect(previous).toEqual(values.slice(9, 40))
    expect(sum(previous)).toBe(sum(values.slice(-62, -31)))
  })

  it('never uses array position: a missing bucket in the middle is not shifted', () => {
    const timestamps = [TODAY - 3 * DAY, TODAY - 1 * DAY, TODAY]
    const { current, previous } = splitPeriods(timestamps, [5, 7, 9], TODAY - DAY)
    expect(current).toEqual([7, 9])
    expect(previous).toEqual([5])
  })

  it('has no previous buckets when the series starts at the cut, and handles empty input', () => {
    expect(splitPeriods([100, 200], [1, 2], 100)).toEqual({ current: [1, 2], previous: [] })
    expect(splitPeriods([], [], 100)).toEqual({ current: [], previous: [] })
  })

  it('week interval for 90d: Monday-based cut, a bucket is never split', () => {
    const weekStart = (t: number) => Math.floor(floorBucket(t * 1000, 'week') / 1000)
    const cut = cutSec(NOW, '90d', 'week')
    // now - 90 d = 2026-09-09 (Wed) -> Monday 2026-09-07
    expect(cut).toBe(Date.UTC(2026, 8, 7) / 1000)
    expect(new Date(cut * 1000).getUTCDay()).toBe(1)
    const timestamps: number[] = []
    for (let t = weekStart(NOW / 1000 - 180 * DAY); t <= NOW / 1000; t += 7 * DAY)
      timestamps.push(t)
    const values = timestamps.map(() => 1)
    const { current, previous } = splitPeriods(timestamps, values, cut)
    expect(current.length).toBe(timestamps.filter((t) => t >= cut).length)
    // the 180-day request starts a week earlier than 14 weeks before the cut: only 13 buckets exist
    expect(previous.length).toBe(current.length - 1)
  })

  it('today: the cut is today 00:00 and the day splits into hour buckets', () => {
    expect(cutSec(NOW, 'today', 'hour')).toBe(TODAY)
  })
})

describe('deltaView', () => {
  it('shows a signed percentage when previous > 0', () => {
    expect(deltaView(112.3, 100)).toMatchObject({ kind: 'pct', up: true })
    const down = deltaView(97.7, 100)
    expect(down).toMatchObject({ kind: 'pct', up: false })
    expect((down as { pct: number }).pct).toBeCloseTo(2.3, 5)
    expect(deltaView(0, 50)).toMatchObject({ kind: 'pct', pct: 100, up: false })
  })

  it('previous 0 and current > 0 is "new"; both 0 or no comparison is none', () => {
    expect(deltaView(5, 0)).toEqual({ kind: 'new' })
    expect(deltaView(0, 0)).toEqual({ kind: 'none' })
    expect(deltaView(5, null)).toEqual({ kind: 'none' }) // today: no previous period
  })
})

describe('yesterday lookups', () => {
  it('finds buckets by timestamp, null when absent', () => {
    const y = yesterdaySec(NOW)
    expect(y).toBe(TODAY - DAY)
    const ts = [y - 7 * DAY, y]
    expect(valueAt(ts, [3, 9], y)).toBe(9)
    expect(valueAt(ts, [3, 9], y - 7 * DAY)).toBe(3)
    expect(valueAt(ts, [3, 9], y - DAY)).toBeNull()
  })

  it('names the weekday in UTC', () => {
    expect(weekdayShort(yesterdaySec(NOW))).toBe('Mon')
  })
})
