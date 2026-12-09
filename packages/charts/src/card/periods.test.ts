import { describe, expect, it } from 'vitest'
import { openPeriodStart } from './periods'

const NOW = Date.UTC(2026, 11, 8, 12, 34, 56, 789) // Tue 2026-12-08 12:34:56.789 UTC

describe('openPeriodStart', () => {
  it('minute', () => {
    expect(openPeriodStart('minute', NOW)).toBe(Date.UTC(2026, 11, 8, 12, 34))
  })
  it('hour', () => {
    expect(openPeriodStart('hour', NOW)).toBe(Date.UTC(2026, 11, 8, 12))
  })
  it('day', () => {
    expect(openPeriodStart('day', NOW)).toBe(Date.UTC(2026, 11, 8))
    expect(openPeriodStart('day', Date.UTC(2026, 11, 8))).toBe(Date.UTC(2026, 11, 8))
  })
  it('week starts on Monday 00:00 UTC (the week of 2026-12-08 starts 2026-12-07)', () => {
    expect(openPeriodStart('week', NOW)).toBe(Date.UTC(2026, 11, 7))
    // Monday itself and Sunday
    expect(openPeriodStart('week', Date.UTC(2026, 11, 7, 3))).toBe(Date.UTC(2026, 11, 7))
    expect(openPeriodStart('week', Date.UTC(2026, 11, 13, 23, 59))).toBe(Date.UTC(2026, 11, 7))
    expect(openPeriodStart('week', Date.UTC(2026, 11, 14))).toBe(Date.UTC(2026, 11, 14))
  })
  it('defaults to the current time', () => {
    const t = openPeriodStart('day')
    expect(t % 86_400_000).toBe(0)
    expect(Date.now() - t).toBeLessThan(86_400_000 + 1000)
  })
})
