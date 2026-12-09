import { describe, expect, it } from 'vitest'
import type { ChartSpec, ColumnsData, RectsData } from '../types'
import {
  bucketRows,
  categoryIndex,
  categoryRows,
  hitColumn,
  hitRect,
  lineRows,
  nearestIndex,
  pxToX,
  pxToY,
  rectsMeta,
  xToPx,
  yToPx,
} from './hit'

describe('nearestIndex', () => {
  const x = Float64Array.of(0, 10, 20, 40)
  it('exact hit', () => {
    expect(nearestIndex(x, 20)).toBe(2)
    expect(nearestIndex(x, 0)).toBe(0)
    expect(nearestIndex(x, 40)).toBe(3)
  })
  it('between points picks the nearer, ties the earlier', () => {
    expect(nearestIndex(x, 14)).toBe(1)
    expect(nearestIndex(x, 16)).toBe(2)
    expect(nearestIndex(x, 15)).toBe(1)
    expect(nearestIndex(x, 31)).toBe(3)
  })
  it('before the first and after the last', () => {
    expect(nearestIndex(x, -100)).toBe(0)
    expect(nearestIndex(x, 1e9)).toBe(3)
  })
  it('empty and NaN', () => {
    expect(nearestIndex(new Float64Array(0), 5)).toBe(-1)
    expect(nearestIndex(x, NaN)).toBe(-1)
    expect(nearestIndex(Float64Array.of(7), 100)).toBe(0)
  })
})

describe('lineRows', () => {
  const cols: ColumnsData = {
    shape: 'columns',
    x: Float64Array.of(0, 1),
    y: [
      Float32Array.of(5, 1),
      Float32Array.of(9, NaN),
      Float32Array.of(7, 3),
      Float32Array.of(NaN, 2),
    ],
    keys: ['a', 'b', 'c', 'd'],
    colors: Uint32Array.of(1, 2, 3, 4),
  }
  it('sorted by value descending, NaN left out', () => {
    expect(lineRows(cols, 0).rows.map((r) => r.key)).toEqual(['b', 'c', 'a'])
    expect(lineRows(cols, 1).rows.map((r) => r.key)).toEqual(['c', 'd', 'a'])
  })
  it('skips hidden series', () => {
    expect(lineRows(cols, 0, Uint8Array.of(0, 1, 0, 0)).rows.map((r) => r.key)).toEqual(['c', 'a'])
  })
  it('caps at max with a +N more count', () => {
    const r = lineRows(cols, 1, null, 2)
    expect(r.rows).toHaveLength(2)
    expect(r.more).toBe(1)
  })
})

const DAY = 86_400_000
const T0 = Date.UTC(2026, 10, 1)

/** 3 days x 3 stacked series, bar = 80 % of the day, centred. */
function stacked(): RectsData {
  const x0: number[] = []
  const x1: number[] = []
  const y0: number[] = []
  const y1: number[] = []
  const series: number[] = []
  for (let d = 0; d < 3; d++) {
    let base = 0
    for (let s = 0; s < 3; s++) {
      const v = (s + 1) * 10 + d
      x0.push(T0 + d * DAY + 0.1 * DAY)
      x1.push(T0 + d * DAY + 0.9 * DAY)
      y0.push(base)
      y1.push(base + v)
      series.push(s)
      base += v
    }
  }
  return {
    shape: 'rects',
    x0: Float64Array.from(x0),
    x1: Float64Array.from(x1),
    y0: Float32Array.from(y0),
    y1: Float32Array.from(y1),
    color: new Uint32Array(9),
    series: Uint16Array.from(series),
    keys: ['a', 'b', 'c'],
  }
}
const specOf = (kind: ChartSpec['kind'], bucket?: 'day'): ChartSpec => ({
  kind,
  x: { type: 'time', ...(bucket ? { bucket } : {}) },
  y: { type: 'linear' },
  ariaLabel: 't',
})

describe('rect hit-test', () => {
  const r = stacked()
  it('finds the rect under the pointer, none above the stack', () => {
    // day 1 (rects 3..5), a = 0..11, b = 11..32, c = 32..63
    expect(hitRect(r, T0 + 1.5 * DAY, 5)).toBe(3)
    expect(hitRect(r, T0 + 1.5 * DAY, 20)).toBe(4)
    expect(hitRect(r, T0 + 1.5 * DAY, 40)).toBe(5)
    expect(hitRect(r, T0 + 1.5 * DAY, 100)).toBe(-1)
    expect(hitRect(r, T0 + 1.02 * DAY, 5)).toBe(-1) // in the gap between bars
  })
  it('hitColumn finds the bucket when the pointer is above the bar', () => {
    expect(hitColumn(r, T0 + 2.5 * DAY)).toBeGreaterThanOrEqual(6)
    expect(hitColumn(r, T0 + 5 * DAY)).toBe(-1)
  })
})

describe('bucket grouping and Total', () => {
  it('lists every rect in the bucket sorted descending, with the stacked total', () => {
    const r = stacked()
    const b = bucketRows(r, specOf('stacked_bar', 'day'), 1)
    expect(b.rows.map((x) => [x.key, x.value])).toEqual([
      ['c', 31],
      ['b', 21],
      ['a', 11],
    ])
    expect(b.total).toBe(63)
    expect(b.start).toBe(T0 + 1.1 * DAY)
    expect(b.more).toBe(0)
  })
  it('no total for plain bars, hidden series are left out', () => {
    const r = stacked()
    const b = bucketRows(r, specOf('bar', 'day'), 0, Uint8Array.of(0, 0, 1))
    expect(b.total).toBeNull()
    expect(b.rows.map((x) => x.key)).toEqual(['b', 'a'])
  })
  it('groups grouped bars with different x0 into one bucket and survives float noise', () => {
    // 3 grouped bars per day, each a third of the 80 % width
    const x0: number[] = []
    const x1: number[] = []
    for (let d = 0; d < 2; d++)
      for (let s = 0; s < 3; s++) {
        const w = (0.8 * DAY) / 3
        x0.push(T0 + d * DAY + 0.1 * DAY + s * w + (s === 2 ? 1e-6 : 0))
        x1.push(T0 + d * DAY + 0.1 * DAY + (s + 1) * w)
      }
    const r: RectsData = {
      shape: 'rects',
      x0: Float64Array.from(x0),
      x1: Float64Array.from(x1),
      y0: new Float32Array(6),
      y1: Float32Array.from([1, 2, 3, 4, 5, 6]),
      color: new Uint32Array(6),
      series: Uint16Array.from([0, 1, 2, 0, 1, 2]),
      keys: ['a', 'b', 'c'],
    }
    const meta = rectsMeta(r, specOf('bar', 'day'))
    expect(meta.buckets).toEqual([0, 1])
    const b = bucketRows(r, specOf('bar', 'day'), 1)
    expect(b.rows.map((x) => x.value)).toEqual([6, 5, 4])
  })
  it('infers the bucket from the median spacing of distinct x0 when the spec has none', () => {
    const meta = rectsMeta(stacked(), specOf('bar'))
    expect(meta.bucket).toBe('day')
    expect(meta.buckets).toEqual([0, 1, 2])
  })
})

describe('category bars', () => {
  const r: RectsData = {
    shape: 'rects',
    x0: Float64Array.of(0, 0, 0),
    x1: Float64Array.of(50, 30, 10),
    y0: Float32Array.of(-0.4, 0.6, 1.6),
    y1: Float32Array.of(0.4, 1.4, 2.4),
    color: new Uint32Array(3),
    series: Uint16Array.of(0, 1, 2),
    keys: ['US', 'DE', 'GB'],
  }
  it('index and rows', () => {
    expect(categoryIndex(r, 0, 'y')).toBe(0)
    expect(categoryIndex(r, 2, 'y')).toBe(2)
    expect(categoryRows(r, 1, 'y')).toEqual([{ series: 1, key: 'DE', color: 0, value: 30 }])
  })
})

describe('scales', () => {
  const layout = {
    plot: { x: 50, y: 10, w: 200, h: 100 },
    x: { domain: [100, 200] as [number, number], ticks: [], interval: null },
    y: { domain: [0, 10] as [number, number], ticks: [], interval: null },
  }
  it('round trip', () => {
    expect(xToPx(layout, 150)).toBe(150)
    expect(pxToX(layout, 150)).toBe(150)
    expect(yToPx(layout, 0)).toBe(110)
    expect(yToPx(layout, 10)).toBe(10)
    expect(pxToY(layout, 60)).toBe(5)
    expect(pxToY(layout, 10, false, true)).toBe(0) // category axis runs top-down
  })
  it('log', () => {
    const l = { ...layout, y: { domain: [1, 100] as [number, number], ticks: [], interval: null } }
    expect(yToPx(l, 10, true)).toBeCloseTo(60)
    expect(pxToY(l, 60, true)).toBeCloseTo(10)
  })
})
