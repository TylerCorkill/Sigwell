import { describe, expect, it } from 'vitest'
import { DAY_MS, computeTime, parseInstant } from '../src/normalise/time'

const R = Date.parse('2026-12-08T15:04:04.250Z')

describe('computeTime', () => {
  it('wire/01 skew', () => {
    const t = computeTime(
      Date.parse('2026-12-08T15:04:05.120Z'),
      Date.parse('2026-12-08T15:04:07.010Z'),
      R,
    )
    expect(t.skewMs).toBe(-2760)
    expect(t.timestamp).toBe('2026-12-08T15:04:02.360Z')
    expect(t.clockSkewCorrected).toBe(true)
  })

  it('no sentAt: no correction, sentAt = receivedAt', () => {
    const t = computeTime(R - 1000, null, R)
    expect(t).toMatchObject({
      skewMs: 0,
      clockSkewCorrected: false,
      sentAt: new Date(R).toISOString(),
    })
  })

  it('skew flag threshold is inclusive at 100 ms', () => {
    expect(computeTime(R, R - 100, R).clockSkewCorrected).toBe(true)
    expect(computeTime(R, R - 99, R).clockSkewCorrected).toBe(false)
  })

  it('clamps future events to receipt + 1h (strictly greater)', () => {
    const clamped = computeTime(R + 2 * 3_600_000, R, R)
    expect(clamped.timestamp).toBe(new Date(R + 3_600_000).toISOString())
    expect(clamped.futureClamped).toBe(true)
    expect(clamped.skewMs).toBe(-3_600_000)
    expect(computeTime(R + 3_600_000, R, R).futureClamped).toBe(false)
  })

  it('late_arrival is strictly more than 24 h', () => {
    expect(computeTime(R - DAY_MS, null, R).lateArrival).toBe(false)
    expect(computeTime(R - DAY_MS - 1, null, R).lateArrival).toBe(true)
    expect(computeTime(R - 23 * 3_600_000, null, R).lateArrival).toBe(false)
    expect(computeTime(R - 25 * 3_600_000, null, R).lateArrival).toBe(true)
  })

  it('range is strictly more than 31 days', () => {
    expect(computeTime(R - 31 * DAY_MS, null, R).outOfRange).toBe(false)
    expect(computeTime(R - 31 * DAY_MS - 1, null, R).outOfRange).toBe(true)
  })
})

describe('parseInstant', () => {
  it('converts offsets and rejects impossible dates', () => {
    expect(parseInstant('2026-12-08T17:00:00+02:00')).toBe(Date.parse('2026-12-08T15:00:00Z'))
    expect(parseInstant('2026-02-31T00:00:00Z')).toBeNull()
    expect(parseInstant('nope')).toBeNull()
    expect(parseInstant(5)).toBeNull()
  })
})
