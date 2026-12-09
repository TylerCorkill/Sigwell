const DAY_MS = 86_400_000
const ALARM_OFFSET_MS = 5 * 60_000 // 00:05:00.000 UTC

/** The next 00:05:00.000 UTC strictly after `nowMs`. */
export function nextArchiveAlarm(nowMs: number): number {
  const dayStart = Math.floor(nowMs / DAY_MS) * DAY_MS
  const today = dayStart + ALARM_OFFSET_MS
  return today > nowMs ? today : today + DAY_MS
}

/** UTC calendar day, `YYYY-MM-DD`. */
export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}
