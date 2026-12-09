import { describe, expect, it } from 'vitest'
import type { ChartSpec, ColumnsData, RectsData } from '../types'
import { buildTable, csvField } from './tableModel'

const DAY = 86_400_000
const T0 = Date.UTC(2025, 10, 1)
const spec = (over: Partial<ChartSpec> = {}): ChartSpec => ({
  kind: 'line',
  x: { type: 'time' },
  y: { type: 'linear' },
  ariaLabel: 'Trend: two series',
  ...over,
})

function cols(n: number, series = 2): ColumnsData {
  return {
    shape: 'columns',
    x: Float64Array.from({ length: n }, (_, i) => T0 + i * DAY),
    y: Array.from({ length: series }, (_, s) =>
      Float32Array.from({ length: n }, (_, i) => (i === 3 && s === 1 ? NaN : 100 * (s + 1) + i)),
    ),
    keys: Array.from({ length: series }, (_, s) => (s === 0 ? 'signup' : `s,${s}"`)),
    colors: new Uint32Array(series),
  }
}

describe('lines table', () => {
  it('30 rows, caption = ariaLabel, x as the tooltip header, missing = empty cell', () => {
    const t = buildTable(spec(), cols(30), null)
    expect(t.rows).toHaveLength(30)
    expect(t.caption).toBe('Trend: two series')
    expect(t.columns).toEqual(['Time (UTC)', 'signup', 's,1"'])
    expect(t.rows[0]).toEqual(['Sat, Nov 1', '100', '200'])
    expect(t.rows[3]![2]).toBe('')
    expect(t.rows[1]![1]).toBe('101')
  })
  it('caps at the most recent 1,000 rows on time axes and says so', () => {
    const t = buildTable(spec(), cols(130_000, 2), null)
    expect(t.rows).toHaveLength(1000)
    expect(t.totalRows).toBe(130_000)
    expect(t.caption).toBe('Trend: two series (showing 1,000 of 130,000 rows)')
    // the first shown row is point 129,000, the last is point 129,999
    const first = new Date(T0 + 129_000 * DAY)
    const last = new Date(T0 + 129_999 * DAY)
    expect(t.rows[0]![0]).toContain(String(first.getUTCDate()))
    expect(t.rows[999]![0]).toContain(String(last.getUTCDate()))
  })
  it('keeps the first 1,000 rows on non-time axes', () => {
    const t = buildTable(spec({ x: { type: 'linear' } }), cols(2000), null)
    expect(t.rows).toHaveLength(1000)
    expect(t.caption).toContain('showing 1,000 of 2,000 rows')
    expect(t.rows[0]![1]).toBe('100')
  })
  it('csv has every row: header + n lines, RFC 4180 quoting, ISO times, raw numbers', () => {
    const t = buildTable(spec(), cols(2000), null)
    const lines = t.csv().split('\r\n')
    expect(lines).toHaveLength(2001)
    expect(lines[0]).toBe('Time (UTC),signup,"s,1"""')
    expect(lines[1]).toBe('2025-11-01T00:00:00.000Z,100,200')
    expect(lines[4]).toBe('2025-11-04T00:00:00.000Z,103,')
  })
  it('percent format on the shown cells, raw in the csv', () => {
    const c: ColumnsData = { ...cols(2, 1), y: [Float32Array.of(0.125, 0.5)] }
    const t = buildTable(spec({ yFormat: 'percent' }), c, null)
    expect(t.rows.map((r) => r[1])).toEqual(['12.5%', '50%'])
    expect(t.csv().split('\r\n')[1]).toBe('2025-11-01T00:00:00.000Z,0.125')
  })
  it('no data: one row "No data"', () => {
    const t = buildTable(spec(), null, null)
    expect(t.rows).toEqual([['No data']])
    expect(t.caption).toBe('Trend: two series')
  })
})

function stackedRects(days: number): RectsData {
  const x0: number[] = []
  const x1: number[] = []
  const y1: number[] = []
  const y0: number[] = []
  const series: number[] = []
  for (let d = 0; d < days; d++) {
    let base = 0
    for (let s = 0; s < 2; s++) {
      x0.push(T0 + d * DAY + 0.1 * DAY)
      x1.push(T0 + d * DAY + 0.9 * DAY)
      y0.push(base)
      y1.push(base + 10 * (s + 1))
      base += 10 * (s + 1)
      series.push(s)
    }
  }
  return {
    shape: 'rects',
    x0: Float64Array.from(x0),
    x1: Float64Array.from(x1),
    y0: Float32Array.from(y0),
    y1: Float32Array.from(y1),
    color: new Uint32Array(x0.length),
    series: Uint16Array.from(series),
    keys: ['a', 'b'],
  }
}

describe('bars table', () => {
  it('buckets as rows, a column per key, Total for stacked bars', () => {
    const t = buildTable(
      spec({ kind: 'stacked_bar', x: { type: 'time', bucket: 'day' } }),
      null,
      stackedRects(14),
    )
    expect(t.rows).toHaveLength(14)
    expect(t.columns).toEqual(['Time (UTC)', 'a', 'b', 'Total'])
    expect(t.rows[0]).toEqual(['Sat, Nov 1', '10', '20', '30'])
    expect(t.csv().split('\r\n')[1]).toBe('2025-11-01T00:00:00.000Z,10,20,30')
  })
  it('no Total for plain bars; category bars are category, value', () => {
    const t = buildTable(spec({ kind: 'bar' }), null, stackedRects(2))
    expect(t.columns).toEqual(['Time (UTC)', 'a', 'b'])
    const cat: RectsData = {
      shape: 'rects',
      x0: Float64Array.of(0, 0),
      x1: Float64Array.of(50, 30),
      y0: Float32Array.of(-0.4, 0.6),
      y1: Float32Array.of(0.4, 1.4),
      color: new Uint32Array(2),
      series: Uint16Array.of(0, 1),
      keys: ['US', 'DE'],
    }
    const c = buildTable(
      spec({
        kind: 'bar',
        x: { type: 'linear' },
        y: { type: 'category' },
        categories: ['US', 'DE'],
      }),
      null,
      cat,
    )
    expect(c.columns).toEqual(['Category', 'Value'])
    expect(c.rows).toEqual([
      ['US', '50'],
      ['DE', '30'],
    ])
  })
})

describe('csvField', () => {
  it('quotes commas, quotes and newlines', () => {
    expect(csvField('plain')).toBe('plain')
    expect(csvField('a,b')).toBe('"a,b"')
    expect(csvField('say "hi"')).toBe('"say ""hi"""')
    expect(csvField('a\nb')).toBe('"a\nb"')
  })
})
