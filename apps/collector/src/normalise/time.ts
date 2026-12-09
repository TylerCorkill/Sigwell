import { isDateTime } from '@analytics/spec'

export const DAY_MS = 86_400_000
export const MAX_AGE_MS = 31 * DAY_MS
export const MAX_FUTURE_MS = 3_600_000
export const SKEW_FLAG_MS = 100

export interface TimeResult {
  timestamp: string
  originalTimestamp: string
  sentAt: string
  receivedAt: string
  skewMs: number
  clockSkewCorrected: boolean
  futureClamped: boolean
  lateArrival: boolean
  /** corrected time is older than 31 days before receipt */
  outOfRange: boolean
}

/** Epoch ms of an RFC 3339 string, or null when it is not a real instant (e.g. Feb 31). */
export function parseInstant(s: unknown): number | null {
  if (typeof s !== 'string' || !isDateTime(s)) return null
  // isDateTime allows day 1-31 for every month; Date.parse would roll Feb 31 into March.
  const [y, mo, d] = [Number(s.slice(0, 4)), Number(s.slice(5, 7)), Number(s.slice(8, 10))]
  if (d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return null
  const ms = Date.parse(s)
  return Number.isFinite(ms) ? ms : null
}

/**
 * @param originalMs  the event's own `timestamp` as epoch ms
 * @param sentAtMs    per-event or batch sentAt as epoch ms; null = none (no correction)
 * @param receivedMs  receipt time as epoch ms
 */
export function computeTime(
  originalMs: number,
  sentAtMs: number | null,
  receivedMs: number,
): TimeResult {
  const skew = sentAtMs === null ? 0 : receivedMs - sentAtMs
  let t = originalMs + skew
  let futureClamped = false
  if (t > receivedMs + MAX_FUTURE_MS) {
    t = receivedMs + MAX_FUTURE_MS
    futureClamped = true
  }
  const skewMs = t - originalMs
  return {
    timestamp: new Date(t).toISOString(),
    originalTimestamp: new Date(originalMs).toISOString(),
    sentAt: new Date(sentAtMs ?? receivedMs).toISOString(),
    receivedAt: new Date(receivedMs).toISOString(),
    skewMs,
    clockSkewCorrected: Math.abs(skewMs) >= SKEW_FLAG_MS,
    futureClamped,
    lateArrival: receivedMs - t > DAY_MS,
    outOfRange: receivedMs - t > MAX_AGE_MS,
  }
}
