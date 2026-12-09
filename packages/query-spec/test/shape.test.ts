import { describe, expect, it } from 'vitest'
import { shapeAeResult, type AeRow, type InsightsQuery } from '../src/index'

const D = 86_400_000
const START = 10 * D
const compiled = { startMs: START, endMs: START + 3 * D, bucketMs: D }
const base: InsightsQuery = {
  kind: 'insights',
  events: ['a', 'b'],
  aggregation: 'total',
  breakdown: 'none',
  interval: 'day',
  range: { lastDays: 2 },
}
const row = (i: number, event: string, value: unknown, dim?: string | null, si = 1): AeRow => ({
  t: START + i * D,
  event,
  dim,
  value: value as number,
  max_si: si,
})

describe('shapeAeResult', () => {
  it('fills empty buckets and gives every event a series (no breakdown)', () => {
    const r = shapeAeResult([row(1, 'a', 5)], compiled, base)
    expect(r.timestamps).toEqual([10 * 86400, 11 * 86400, 12 * 86400])
    expect(r.series).toEqual([
      { label: 'a', data: [0, 5, 0] },
      { label: 'b', data: [0, 0, 0] },
    ])
    expect(r.sampled).toBe(false)
  })
  it('reads string numbers, treats null/NaN/missing as 0, drops out-of-range rows', () => {
    const rows: AeRow[] = [
      { t: String(START), event: 'a', value: '7', max_si: '1' },
      row(1, 'a', null),
      row(2, 'a', 'abc'),
      { t: START + D, event: 'a', max_si: 1 },
      row(3, 'a', 99), // past the end
      row(-1, 'a', 99), // before the start
      { t: START + 1000, event: 'a', value: 99, max_si: 1 }, // not a bucket start
      row(0, 'zzz', 99), // not in q.events
    ]
    expect(shapeAeResult(rows, compiled, base).series[0]!.data).toEqual([7, 0, 0])
  })
  it('sets sampled from max_si', () => {
    expect(shapeAeResult([row(0, 'a', 1, null, 4)], compiled, base).sampled).toBe(true)
    expect(
      shapeAeResult([{ t: START, event: 'a', value: 1, max_si: '2' }], compiled, base).sampled,
    ).toBe(true)
  })
  it('labels: one event + breakdown uses dim; several events use "event · dim"; empty dim -> (none)', () => {
    const one = { ...base, events: ['a'], breakdown: 'country' as const }
    expect(
      shapeAeResult([row(0, 'a', 1, 'US'), row(0, 'a', 2, '')], compiled, one).series.map(
        (s) => s.label,
      ),
    ).toEqual(['(none)', 'US'])
    const many = { ...base, breakdown: 'country' as const }
    expect(
      shapeAeResult([row(0, 'b', 1, 'US')], compiled, many).series.map((s) => s.label),
    ).toEqual(['b · US'])
  })
  it('with a breakdown, an event with no rows yields no series', () => {
    const q = { ...base, breakdown: 'os' as const }
    expect(shapeAeResult([], compiled, q).series).toEqual([])
  })
  it('ranks by total desc, ties by dim asc, per event; events in q.events order', () => {
    const q = { ...base, breakdown: 'os' as const }
    const rows = [
      row(0, 'b', 3, 'x'),
      row(0, 'a', 1, 'beta'),
      row(1, 'a', 1, 'alpha'),
      row(2, 'a', 9, 'zed'),
      row(1, 'a', 1, 'beta'),
    ]
    expect(shapeAeResult(rows, compiled, q).series.map((s) => s.label)).toEqual([
      'a · zed',
      'a · beta',
      'a · alpha',
      'b · x',
    ])
  })
  it('keeps top 10 and adds Other only when more than 10 dims', () => {
    const q = { ...base, events: ['a'], breakdown: 'os' as const }
    const mk = (n: number) =>
      Array.from({ length: n }, (_, i) =>
        row(i % 3, 'a', 100 - i, `d${String(i).padStart(2, '0')}`),
      )
    const ten = shapeAeResult(mk(10), compiled, q).series
    expect(ten).toHaveLength(10)
    expect(ten.some((s) => s.label === 'Other')).toBe(false)
    const twelve = shapeAeResult(mk(12), compiled, q).series
    expect(twelve).toHaveLength(11)
    const other = twelve[10]!
    expect(other.label).toBe('Other')
    // d10 (90) is in bucket 1, d11 (89) in bucket 2
    expect(other.data).toEqual([0, 90, 89])
    const multi = shapeAeResult(
      mk(12).map((r) => ({ ...r, event: 'a' })),
      compiled,
      { ...q, events: ['a', 'b'] },
    )
    expect(multi.series.at(-1)!.label).toBe('a · Other')
  })
})
