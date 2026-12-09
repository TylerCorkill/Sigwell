import { describe, expect, it } from 'vitest'
import { foldCountries, stackRects } from './CountryCard'

const s = (label: string, data: number[]) => ({ label, data })

describe('foldCountries', () => {
  it('keeps the first 5 and folds the rest plus T18 "Other" into one Other', () => {
    const series = [
      ...['US', 'DE', 'FR', 'GB', 'JP', 'BR', 'IN'].map((c, i) => s(c, [10 - i, 1])),
      s('Other', [100, 100]),
    ]
    const out = foldCountries(series)
    expect(out.map((x) => x.label)).toEqual(['US', 'DE', 'FR', 'GB', 'JP', 'Other'])
    expect(out[5]!.data).toEqual([5 + 4 + 100, 1 + 1 + 100])
  })

  it('adds no Other when there are 5 or fewer countries', () => {
    expect(foldCountries([s('US', [1]), s('DE', [2])]).map((x) => x.label)).toEqual(['US', 'DE'])
  })
})

describe('stackRects', () => {
  it('stacks per bucket, 70 % wide and centred, skipping zeros', () => {
    const day = 86_400_000
    const r = stackRects([0, 86_400], day, [s('US', [3, 0]), s('DE', [2, 5])], (k) =>
      k === 'US' ? '#257de0' : '#f47230',
    )
    expect(r.keys).toEqual(['US', 'DE'])
    expect(r.x0.length).toBe(3)
    expect([...r.y0]).toEqual([0, 3, 0]) // US@0, DE@0 stacked on US, DE@1 on the floor
    expect([...r.y1]).toEqual([3, 5, 5])
    expect(r.x0[0]).toBeCloseTo(day * 0.15)
    expect(r.x1[0]! - r.x0[0]!).toBeCloseTo(day * 0.7)
    expect([...r.series]).toEqual([0, 1, 1])
    expect(r.color[0]).toBe(0x257de0ff)
  })
})
