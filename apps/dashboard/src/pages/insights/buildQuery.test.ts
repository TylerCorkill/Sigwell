import { describe, expect, it } from 'vitest'
import {
  barMode,
  buildQuery,
  type QueryInput,
  isEmptyResult,
  rangeToLastDays,
  resultSubtitle,
  resultTitle,
  seriesTotals,
} from './buildQuery'
import { intervalForRange, resolveSearch } from './search'

const base: QueryInput = {
  events: ['signup', 'login'],
  measure: 'total',
  breakdown: 'none',
  interval: 'day',
  range: '30d',
}

describe('buildQuery', () => {
  it('sends every event without a breakdown', () => {
    expect(buildQuery(base)).toEqual({
      kind: 'insights',
      events: ['signup', 'login'],
      aggregation: 'total',
      breakdown: 'none',
      interval: 'day',
      range: { lastDays: 30 },
    })
  })

  it('sends only events[0] with a breakdown', () => {
    const q = buildQuery({ ...base, breakdown: 'country' })
    expect(q.events).toEqual(['signup'])
    expect(q.breakdown).toBe('country')
  })

  it('maps ranges to lastDays', () => {
    expect((['today', '7d', '30d', '90d'] as const).map((r) => [r, rangeToLastDays(r)])).toEqual([
      ['today', 0],
      ['7d', 7],
      ['30d', 30],
      ['90d', 90],
    ])
    expect(buildQuery({ ...base, range: 'today', interval: 'hour' }).range).toEqual({
      lastDays: 0,
    })
  })

  it('keeps the interval when the new range allows it, else uses the range default', () => {
    // 7d + hour -> 30d: hour is not allowed, default day
    const kept = resolveSearch({ range: '7d', interval: 'hour' })
    expect(kept.interval).toBe('hour')
    const afterRange = { range: '30d' as const, interval: intervalForRange('30d', kept.interval) }
    expect(resolveSearch(afterRange).interval).toBe('day')
    // 30d + week -> 90d: still allowed
    expect(intervalForRange('90d', 'week')).toBe('week')
    // today + minute -> 7d: not allowed, default day
    expect(
      resolveSearch({ range: '7d', interval: intervalForRange('7d', 'minute') }).interval,
    ).toBe('day')
  })
})

describe('titles and modes', () => {
  it('states the measure, events and breakdown', () => {
    expect(resultTitle(buildQuery(base))).toBe('Total of signup, login')
    expect(resultTitle(buildQuery({ ...base, measure: 'unique_users', breakdown: 'os' }))).toBe(
      'Unique users of signup by OS',
    )
  })

  it('describes the chart in the subtitle', () => {
    const q = buildQuery({ ...base, breakdown: 'country' })
    expect(resultSubtitle('bar', '30d', q)).toBe('Daily · 30 days · stacked bar')
    expect(resultSubtitle('line', 'today', { ...q, interval: 'minute' })).toBe(
      'Per minute · today · trend line',
    )
    expect(resultSubtitle('table', '7d', { ...q, interval: 'hour' })).toBe(
      'Hourly · 7 days · table',
    )
  })

  it('stacks only totals with a breakdown', () => {
    expect(barMode({ aggregation: 'total', breakdown: 'country' })).toBe('stacked')
    expect(barMode({ aggregation: 'total', breakdown: 'none' })).toBe('grouped')
    expect(barMode({ aggregation: 'unique_users', breakdown: 'country' })).toBe('grouped')
  })
})

describe('seriesTotals', () => {
  it('averages the complete buckets only (all but the last)', () => {
    const [r] = seriesTotals([{ label: 'a', data: [10, 20, 30, 100] }])
    expect(r!.total).toBe(160)
    expect(r!.perInterval).toBe(20)
  })

  it('has no average without a complete bucket', () => {
    expect(seriesTotals([{ label: 'a', data: [5] }])[0]!.perInterval).toBeNull()
  })

  it('detects empty results', () => {
    expect(isEmptyResult([])).toBe(true)
    expect(isEmptyResult([{ data: [0, 0] }])).toBe(true)
    expect(isEmptyResult([{ data: [0, 1] }])).toBe(false)
  })
})
