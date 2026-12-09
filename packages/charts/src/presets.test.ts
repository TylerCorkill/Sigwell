import { describe, expect, it } from 'vitest'
import { barsFromSeries, rgba, topNBars } from './presets'

const DAY = 86_400_000
const colors: Record<string, string> = {
  a: '#257de0',
  b: '#f47230',
  c: '#00b894',
  Other: '#9c9c9c',
}
const colorFor = (k: string) => colors[k]!
const ts = [0, 86_400, 172_800, 259_200] // seconds
const series = [
  { key: 'a', data: [1, 2, 3, 4] },
  { key: 'b', data: [10, 0, 30, NaN] },
  { key: 'c', data: [100, 200, 300, 400] },
]

describe('barsFromSeries stacked', () => {
  const r = barsFromSeries({ timestamps: ts, intervalMs: DAY, series, colorFor, mode: 'stacked' })

  it('stacks in series order, skipping zero and missing values', () => {
    // a: 4 rects, b: 2 (0 and NaN skipped), c: 4
    expect(r.x0.length).toBe(10)
    for (const a of [r.x1, r.y0, r.y1, r.color, r.series]) expect(a.length).toBe(10)
    expect(r.keys).toEqual(['a', 'b', 'c'])
    // bucket 0: a 0..1, b 1..11, c 11..111
    const at = (s: number, bucket: number) => {
      const i = [...r.series].findIndex(
        (v, k) => v === s && r.x0[k]! >= bucket * DAY && r.x0[k]! < (bucket + 1) * DAY,
      )
      return [r.y0[i], r.y1[i]]
    }
    expect(at(0, 0)).toEqual([0, 1])
    expect(at(1, 0)).toEqual([1, 11])
    expect(at(2, 0)).toEqual([11, 111])
    // bucket 1: b is 0 -> c sits on a
    expect(at(2, 1)).toEqual([2, 202])
    // bucket 3: b is NaN -> adds nothing
    expect(at(2, 3)).toEqual([4, 404])
  })

  it('centres the bar in the bucket with the default gap of 0.2', () => {
    expect(r.x0[0]).toBe(0.1 * DAY)
    expect(r.x1[0]).toBeCloseTo(0.9 * DAY, 3)
  })

  it('timestamps are seconds, rects are ms', () => {
    const t = barsFromSeries({
      timestamps: [1_700_000_000],
      intervalMs: 60_000,
      series: [{ key: 'a', data: [5] }],
      colorFor,
      mode: 'stacked',
      gap: 0,
    })
    expect(t.x0[0]).toBe(1_700_000_000_000)
    expect(t.x1[0]).toBe(1_700_000_060_000)
  })

  it('resolves colours to 0xRRGGBBFF', () => {
    expect(r.color[0]).toBe(0x257de0ff)
    expect(rgba('#9c9c9c')).toBe(0x9c9c9cff)
    expect(r.color[0]! >>> 0).toBe(0x257de0ff)
  })

  it('rejects negative values', () => {
    expect(() =>
      barsFromSeries({
        timestamps: [0],
        intervalMs: DAY,
        series: [{ key: 'a', data: [-1] }],
        colorFor,
        mode: 'stacked',
      }),
    ).toThrow('stacked bars need non-negative values')
  })
})

describe('barsFromSeries grouped', () => {
  it('splits the bar width between the series and keeps empty slots', () => {
    const r = barsFromSeries({
      timestamps: ts,
      intervalMs: DAY,
      series,
      colorFor,
      mode: 'grouped',
      gap: 0.4,
    })
    // 4 buckets x 3 series minus b's 0 and NaN
    expect(r.x0.length).toBe(10)
    const slot = (0.6 * DAY) / 3
    // bucket 1 (b is 0): a in slot 0, c still in slot 2
    const k = [...r.series].findIndex((s, i) => s === 2 && r.x0[i]! >= DAY && r.x0[i]! < 2 * DAY)
    expect(r.x0[k]).toBeCloseTo(DAY + 0.2 * DAY + 2 * slot, 3)
    expect(r.x1[k]! - r.x0[k]!).toBeCloseTo(slot, 3)
    expect([r.y0[k], r.y1[k]]).toEqual([0, 200])
  })

  it('allows negative values (y0 = value, y1 = 0)', () => {
    const r = barsFromSeries({
      timestamps: [0],
      intervalMs: DAY,
      series: [{ key: 'a', data: [-5] }],
      colorFor,
      mode: 'grouped',
    })
    expect([r.y0[0], r.y1[0]]).toEqual([-5, 0])
  })

  it('clamps gap to [0, 0.9]', () => {
    const wide = barsFromSeries({
      timestamps: [0],
      intervalMs: 100,
      series: [{ key: 'a', data: [1] }],
      colorFor,
      mode: 'grouped',
      gap: -3,
    })
    expect([wide.x0[0], wide.x1[0]]).toEqual([0, 100])
    const thin = barsFromSeries({
      timestamps: [0],
      intervalMs: 100,
      series: [{ key: 'a', data: [1] }],
      colorFor,
      mode: 'grouped',
      gap: 5,
    })
    expect(thin.x0[0]).toBeCloseTo(45, 9)
    expect(thin.x1[0]).toBeCloseTo(55, 9)
  })
})

describe('barsFromSeries input checks', () => {
  it('throws on a length mismatch and a bad interval', () => {
    expect(() =>
      barsFromSeries({
        timestamps: [0, 1],
        intervalMs: DAY,
        series: [{ key: 'a', data: [1] }],
        colorFor,
        mode: 'grouped',
      }),
    ).toThrow('series a length != timestamps length')
    expect(() =>
      barsFromSeries({ timestamps: [0], intervalMs: 0, series: [], colorFor, mode: 'grouped' }),
    ).toThrow('intervalMs must be > 0')
  })

  it('empty timestamps give an empty chart', () => {
    const r = barsFromSeries({
      timestamps: [],
      intervalMs: DAY,
      series: [{ key: 'a', data: [] }],
      colorFor,
      mode: 'stacked',
    })
    expect(r.x0.length).toBe(0)
    expect(r.keys).toEqual(['a'])
  })

  it('null and undefined are missing buckets', () => {
    const r = barsFromSeries({
      timestamps: [0, 1, 2],
      intervalMs: DAY,
      series: [{ key: 'a', data: [1, null, undefined] }],
      colorFor,
      mode: 'stacked',
    })
    expect(r.x0.length).toBe(1)
  })
})

describe('topNBars', () => {
  it('builds screen-term rects in the given order, with Other grey', () => {
    const { data, categories } = topNBars({
      rows: [
        { key: 'a', value: 10 },
        { key: 'b', value: 5 },
        { key: 'Other', value: 2 },
      ],
      colorFor,
    })
    expect(categories).toEqual(['a', 'b', 'Other'])
    expect(data.keys).toEqual(categories)
    expect([...data.x0]).toEqual([0, 0, 0])
    expect([...data.x1]).toEqual([10, 5, 2])
    expect([...data.y0].map((v) => +v.toFixed(3))).toEqual([-0.4, 0.6, 1.6])
    expect([...data.y1].map((v) => +v.toFixed(3))).toEqual([0.4, 1.4, 2.4])
    expect([...data.series]).toEqual([0, 1, 2])
    expect(data.color[2]).toBe(0x9c9c9cff)
  })
})
