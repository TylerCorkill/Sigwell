import { describe, expect, it } from 'vitest'
import {
  decodeEvents,
  defaultEvent,
  encodeEvents,
  intervalForRange,
  resolveSearch,
  validateInsightsSearch,
} from './search'

describe('events param', () => {
  it('round-trips names with a comma and $-names', () => {
    const names = ['$page', 'a,b', 'plain', 'with space/slash']
    const enc = encodeEvents(names)
    expect(enc).toBe('%24page,a%2Cb,plain,with%20space%2Fslash')
    expect(decodeEvents(enc)).toEqual(names)
  })

  it('drops empty, undecodable and duplicate names and keeps the first 10', () => {
    expect(decodeEvents('a,,b,%E0%A4%A,a,c')).toEqual(['a', 'b', 'c'])
    const many = Array.from({ length: 14 }, (_, i) => `e${i}`)
    expect(decodeEvents(encodeEvents(many))).toEqual(many.slice(0, 10))
  })

  it('accepts the array form and values the router JSON-parsed', () => {
    expect(decodeEvents(['x,y', 'z'])).toEqual(['x,y', 'z'])
    expect(decodeEvents(123)).toEqual(['123'])
    expect(decodeEvents(undefined)).toEqual([])
    expect(decodeEvents({})).toEqual([])
  })
})

describe('validateInsightsSearch', () => {
  it('has no keys but range by default', () => {
    expect(validateInsightsSearch({})).toEqual({ range: '30d' })
    expect(validateInsightsSearch(undefined as never)).toEqual({ range: '30d' })
  })

  it('keeps valid values and drops invalid ones', () => {
    expect(
      validateInsightsSearch({
        range: '7d',
        events: '%24page,signup',
        measure: 'unique_users',
        breakdown: 'country',
        interval: 'hour',
        chart: 'bar',
      }),
    ).toEqual({
      range: '7d',
      events: '%24page,signup',
      measure: 'unique_users',
      breakdown: 'country',
      interval: 'hour',
      chart: 'bar',
    })
    expect(
      validateInsightsSearch({ measure: 'p90', breakdown: 'planet', chart: 'pie', events: '' }),
    ).toEqual({ range: '30d' })
  })

  it('maps property:x breakdowns to the default (none)', () => {
    const s = validateInsightsSearch({ breakdown: 'property:plan' })
    expect(s.breakdown).toBeUndefined()
    expect(resolveSearch(s).breakdown).toBe('none')
  })

  it('accepts an interval only when the range allows it', () => {
    expect(validateInsightsSearch({ range: 'today', interval: 'minute' }).interval).toBe('minute')
    expect(validateInsightsSearch({ range: 'today', interval: 'day' }).interval).toBeUndefined()
    expect(validateInsightsSearch({ range: '30d', interval: 'hour' }).interval).toBeUndefined()
    expect(validateInsightsSearch({ range: '90d', interval: 'week' }).interval).toBe('week')
    expect(validateInsightsSearch({ range: '7d', interval: 'week' }).interval).toBeUndefined()
  })

  it('normalises events to the encoded form', () => {
    expect(validateInsightsSearch({ events: ['a,b', 'c'] }).events).toBe('a%2Cb,c')
  })
})

describe('resolveSearch', () => {
  it('applies the defaults per range', () => {
    expect(resolveSearch({ range: '30d' })).toEqual({
      range: '30d',
      events: null,
      measure: 'total',
      breakdown: 'none',
      interval: 'day',
      chart: 'line',
    })
    expect(resolveSearch({ range: 'today' }).interval).toBe('hour')
    expect(resolveSearch({ range: '7d' }).interval).toBe('day')
    expect(resolveSearch({ range: '90d' }).interval).toBe('day')
  })
})

describe('intervalForRange / defaultEvent', () => {
  it('keeps an allowed interval and clears a disallowed one', () => {
    expect(intervalForRange('7d', 'hour')).toBe('hour')
    expect(intervalForRange('30d', 'hour')).toBeUndefined()
    expect(intervalForRange('today', undefined)).toBeUndefined()
  })

  it('picks the first non-$ event, else $page, else null', () => {
    expect(defaultEvent(['$page', 'signup', 'x'])).toBe('signup')
    expect(defaultEvent(['$page', '$identify'])).toBe('$page')
    expect(defaultEvent([])).toBeNull()
  })
})
