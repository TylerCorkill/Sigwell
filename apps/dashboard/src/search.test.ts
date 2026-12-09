import { describe, expect, it } from 'vitest'
import { rangeToLastDays, validateGlobalSearch } from './search'

describe('search', () => {
  it('defaults to 30d and never throws', () => {
    expect(validateGlobalSearch({})).toEqual({ range: '30d' })
    expect(validateGlobalSearch({ range: 'bogus' })).toEqual({ range: '30d' })
    expect(validateGlobalSearch({ range: 7 })).toEqual({ range: '30d' })
    expect(validateGlobalSearch(undefined as never)).toEqual({ range: '30d' })
  })
  it('keeps valid ranges', () => {
    for (const r of ['today', '7d', '30d', '90d'] as const) {
      expect(validateGlobalSearch({ range: r })).toEqual({ range: r })
    }
  })
  it('maps to lastDays', () => {
    expect((['today', '7d', '30d', '90d'] as const).map((r) => rangeToLastDays(r))).toEqual([
      0, 7, 30, 90,
    ])
  })
})
