import { describe, expect, it } from 'vitest'
import {
  bucketFromSpacing,
  bytes,
  compact,
  currency,
  duration,
  floorBucket,
  formatBucket,
  formatTimeTick,
  formatValue,
  medianSpacing,
  percent,
  truncate,
} from './format'

const utc = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) =>
  Date.UTC(y, mo - 1, d, h, mi, s)

describe('value formats', () => {
  it('count is compact', () => {
    expect(formatValue(0)).toBe('0')
    expect(formatValue(999)).toBe('999')
    expect(formatValue(1234, 'count')).toBe('1.2K')
    expect(formatValue(3_400_000, 'count')).toBe('3.4M')
    expect(compact(1_234_567)).toBe('1.2M')
    expect(compact(-1500)).toBe('-1.5K')
    expect(formatValue(NaN)).toBe('')
  })
  it('percent takes a fraction', () => {
    expect(formatValue(0.125, 'percent')).toBe('12.5%')
    expect(formatValue(0.5, 'percent')).toBe('50%')
    expect(formatValue(0.034, 'percent')).toBe('3.4%')
    expect(percent(1)).toBe('100%')
    expect(percent(0)).toBe('0%')
  })
  it('currency is USD compact', () => {
    expect(formatValue(0, 'currency')).toBe('$0')
    expect(formatValue(1234, 'currency')).toBe('$1.2K')
    expect(formatValue(2_500_000, 'currency')).toBe('$2.5M')
    expect(currency(-1234)).toBe('-$1.2K')
  })
  it('duration is in seconds', () => {
    expect(formatValue(45, 'duration')).toBe('45s')
    expect(formatValue(720, 'duration')).toBe('12m')
    expect(formatValue(12240, 'duration')).toBe('3.4h')
    expect(duration(183_600)).toBe('2.1d')
  })
  it('bytes', () => {
    expect(bytes(1_400_000)).toBe('1.4 MB')
    expect(bytes(950)).toBe('950 B')
    expect(bytes(25_000_000)).toBe('25 MB')
  })
})

describe('time ticks (UTC, chosen by the layout interval)', () => {
  it('1s to 30s: HH:mm:ss', () => {
    expect(formatTimeTick(utc(2026, 11, 27, 14, 3, 22), '1s')).toBe('14:03:22')
    expect(formatTimeTick(utc(2026, 11, 27, 9, 0, 5), '5s')).toBe('09:00:05')
    expect(formatTimeTick(utc(2026, 11, 27, 0, 0, 30), '30s')).toBe('00:00:30')
  })
  it('1m to 12h: HH:mm, midnight shows the date', () => {
    expect(formatTimeTick(utc(2026, 11, 27, 14, 5), '1m')).toBe('14:05')
    expect(formatTimeTick(utc(2026, 11, 27, 6, 30), '30m')).toBe('06:30')
    expect(formatTimeTick(utc(2026, 11, 27, 12), '12h')).toBe('12:00')
    expect(formatTimeTick(utc(2026, 11, 28, 0, 0), '3h')).toBe('Nov 28')
    expect(formatTimeTick(utc(2026, 11, 28, 0, 0), '15m')).toBe('Nov 28')
    expect(formatTimeTick(utc(2026, 11, 28, 0, 1), '1m')).toBe('00:01')
  })
  it('1d, 2d, 7d: MMM D', () => {
    expect(formatTimeTick(utc(2026, 11, 27), '1d')).toBe('Nov 27')
    expect(formatTimeTick(utc(2026, 12, 1), '2d')).toBe('Dec 1')
    expect(formatTimeTick(utc(2026, 1, 5), '7d')).toBe('Jan 5')
  })
  it('1mo, 3mo: MMM YYYY', () => {
    expect(formatTimeTick(utc(2026, 11, 1), '1mo')).toBe('Nov 2026')
    expect(formatTimeTick(utc(2027, 1, 1), '3mo')).toBe('Jan 2027')
    expect(formatTimeTick(utc(2026, 4, 1), '1mo')).toBe('Apr 2026')
  })
  it('1y and Ny: YYYY', () => {
    expect(formatTimeTick(utc(2026, 1, 1), '1y')).toBe('2026')
    expect(formatTimeTick(utc(2030, 1, 1), '10y')).toBe('2030')
    expect(formatTimeTick(utc(2000, 1, 1), '5y')).toBe('2000')
  })
})

describe('bucket headers', () => {
  const t = utc(2025, 11, 27, 14, 3, 22) // Thu
  it('second', () => expect(formatBucket(t, 'second')).toBe('14:03:22'))
  it('minute and hour', () => {
    expect(formatBucket(t, 'minute')).toBe('Thu, Nov 27 14:03')
    expect(formatBucket(t, 'hour')).toBe('Thu, Nov 27 14:00')
  })
  it('day', () => expect(formatBucket(t, 'day')).toBe('Thu, Nov 27'))
  it('week starts on Monday', () => {
    expect(formatBucket(t, 'week')).toBe('Week of Mon, Nov 24')
    expect(formatBucket(utc(2025, 11, 30, 23), 'week')).toBe('Week of Mon, Nov 24')
    expect(formatBucket(utc(2025, 11, 24), 'week')).toBe('Week of Mon, Nov 24')
  })
  it('month', () => expect(formatBucket(t, 'month')).toBe('Nov 2025'))
  it('floorBucket', () => {
    expect(floorBucket(t, 'month')).toBe(utc(2025, 11, 1))
    expect(floorBucket(t, 'day')).toBe(utc(2025, 11, 27))
    expect(floorBucket(utc(2026, 12, 8, 5), 'week')).toBe(utc(2026, 12, 7))
  })
})

describe('bucket inference', () => {
  it('maps the median spacing', () => {
    expect(bucketFromSpacing(1000)).toBe('second')
    expect(bucketFromSpacing(60_000)).toBe('minute')
    expect(bucketFromSpacing(3_600_000)).toBe('hour')
    expect(bucketFromSpacing(86_400_000)).toBe('day')
    expect(bucketFromSpacing(7 * 86_400_000)).toBe('week')
    expect(bucketFromSpacing(30 * 86_400_000)).toBe('month')
  })
  it('median ignores repeated values and outliers', () => {
    expect(medianSpacing([0, 0, 10, 20, 30, 1000])).toBe(10)
    expect(medianSpacing([5])).toBe(0)
  })
})

describe('truncate', () => {
  it('adds an ellipsis', () => {
    expect(truncate('checkout_completed', 8)).toBe('checkou…')
    expect(truncate('abc', 8)).toBe('abc')
  })
})
