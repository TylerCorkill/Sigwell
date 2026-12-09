// Label formats of the overlay (T26). Port of `fmt` in `app/src/theme.ts` plus the UTC time labels. Pure TypeScript.
// Everything time-related is UTC: AE and the archive bucket in UTC, so the labels match the buckets.

import type { Bucket, ChartSpec } from '../types'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export const SECOND = 1000
export const MINUTE = 60 * SECOND
export const HOUR = 60 * MINUTE
export const DAY = 24 * HOUR

const pad = (n: number) => (n < 10 ? `0${n}` : String(n))

const compactFormat = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
})

/** `1234` to `1.2K`, `3400000` to `3.4M`. */
export function compact(v: number): string {
  if (!Number.isFinite(v)) return ''
  return compactFormat.format(v)
}

/** `fmt.dur`: seconds to `45s` / `12m` / `3.4h` / `2.1d`. */
export function duration(s: number): string {
  return s < 60
    ? `${Math.round(s)}s`
    : s < 3600
      ? `${Math.round(s / 60)}m`
      : s < 86400
        ? `${(s / 3600).toFixed(1)}h`
        : `${(s / 86400).toFixed(1)}d`
}

/** A fraction as a percentage with at most one decimal: `0.125` to `12.5%`, `0.5` to `50%`, `0.034` to `3.4%`. */
export function percent(v: number): string {
  const p = Math.round(v * 1000) / 10
  return `${Number.isInteger(p) ? p.toFixed(0) : p.toFixed(1)}%`
}

export function currency(v: number): string {
  const s = compact(Math.abs(v))
  return `${v < 0 ? '-' : ''}$${s}`
}

/** A value on the value axis / in tooltips by `spec.yFormat` (default `count`). */
export function formatValue(v: number, format: ChartSpec['yFormat'] = 'count'): string {
  if (!Number.isFinite(v)) return ''
  switch (format) {
    case 'percent':
      return percent(v)
    case 'currency':
      return currency(v)
    case 'duration':
      return duration(v)
    default:
      return compact(v)
  }
}

/** Bytes for the loading text: `1400000` to `1.4 MB`. */
export function bytes(b: number): string {
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (b >= 1000 && i < u.length - 1) {
    b /= 1000
    i++
  }
  return `${b.toFixed(b < 10 ? 1 : 0)} ${u[i]}`
}

// ---- time (UTC) --------------------------------------------------------------------

const hhmm = (d: Date) => `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
const hhmmss = (d: Date) => `${hhmm(d)}:${pad(d.getUTCSeconds())}`
const monD = (d: Date) => `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`
const dowMonD = (d: Date) => `${DAYS[d.getUTCDay()]}, ${monD(d)}`

/**
 * An x tick label for the interval `layout().x.interval` chose (never guessed from pixel spacing). A tick exactly on
 * 00:00 UTC of an intraday axis shows the date instead, so day changes are visible.
 */
export function formatTimeTick(ms: number, interval: string | null): string {
  const d = new Date(ms)
  switch (interval) {
    case '1s':
    case '5s':
    case '15s':
    case '30s':
      return hhmmss(d)
    case '1m':
    case '5m':
    case '15m':
    case '30m':
    case '1h':
    case '3h':
    case '6h':
    case '12h':
      return ms % DAY === 0 ? monD(d) : hhmm(d)
    case '1d':
    case '2d':
    case '7d':
      return monD(d)
    case '1mo':
    case '3mo':
      return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
    default:
      // `1y`, `Ny`, or no interval at all
      return interval && /^\d+y$/.test(interval)
        ? String(d.getUTCFullYear())
        : `${monD(d)} ${hhmm(d)}`
  }
}

/** Start of the UTC bucket that contains `ms`. Weeks start on Monday. */
export function floorBucket(ms: number, bucket: Bucket): number {
  switch (bucket) {
    case 'second':
      return Math.floor(ms / SECOND) * SECOND
    case 'minute':
      return Math.floor(ms / MINUTE) * MINUTE
    case 'hour':
      return Math.floor(ms / HOUR) * HOUR
    case 'day':
      return Math.floor(ms / DAY) * DAY
    case 'week': {
      const day = Math.floor(ms / DAY) * DAY
      const dow = (new Date(day).getUTCDay() + 6) % 7 // Monday = 0
      return day - dow * DAY
    }
    case 'month': {
      const d = new Date(ms)
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)
    }
  }
}

/** Header / table first column for a time x value, by bucket. `ms` is floored to the bucket first. */
export function formatBucket(ms: number, bucket: Bucket): string {
  const d = new Date(floorBucket(ms, bucket))
  switch (bucket) {
    case 'second':
      return hhmmss(d)
    case 'minute':
    case 'hour':
      return `${dowMonD(d)} ${hhmm(d)}`
    case 'day':
      return dowMonD(d)
    case 'week':
      return `Week of ${dowMonD(d)}`
    case 'month':
      return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`
  }
}

export const BUCKET_MS: Record<Exclude<Bucket, 'month'>, number> & { month: number } = {
  second: SECOND,
  minute: MINUTE,
  hour: HOUR,
  day: DAY,
  week: 7 * DAY,
  month: 30 * DAY,
}

/** ms of the median spacing -> bucket (`<= 1 s` second, `<= 1 min` minute, `<= 1 h` hour, `<= 1 d` day, `<= 7 d` week, else month). */
export function bucketFromSpacing(ms: number): Bucket {
  if (!(ms > 0)) return 'day'
  if (ms <= SECOND) return 'second'
  if (ms <= MINUTE) return 'minute'
  if (ms <= HOUR) return 'hour'
  if (ms <= DAY) return 'day'
  if (ms <= 7 * DAY) return 'week'
  return 'month'
}

/** Median of the positive gaps between consecutive distinct sorted values. */
export function medianSpacing(sorted: ArrayLike<number>): number {
  const gaps: number[] = []
  let prev = NaN
  for (let i = 0; i < sorted.length; i++) {
    const v = sorted[i]!
    if (Number.isFinite(prev) && v > prev) gaps.push(v - prev)
    prev = v
  }
  if (gaps.length === 0) return 0
  gaps.sort((a, b) => a - b)
  return gaps[Math.floor(gaps.length / 2)]!
}

/** Truncate with `…` so the text is at most `maxChars` long. */
export function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return maxChars <= 1 ? '…' : `${text.slice(0, maxChars - 1)}…`
}

/** ISO 8601 UTC for the CSV (`2026-12-08T00:00:00.000Z`). */
export function isoUtc(ms: number): string {
  return new Date(ms).toISOString()
}
