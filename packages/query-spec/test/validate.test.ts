import { describe, expect, it } from 'vitest'
import { resolveRange, validateInsights, type InsightsQuery } from '../src/index'

const NOW = 1796742244250 // 2026-12-08T15:04:04.250Z, a Tuesday
const base: InsightsQuery = {
  kind: 'insights',
  events: ['signed_up'],
  aggregation: 'total',
  breakdown: 'none',
  interval: 'day',
  range: { lastDays: 7 },
}
const q = (over: Partial<InsightsQuery>): InsightsQuery => ({ ...base, ...over })
const code = (v: unknown) => {
  const r = validateInsights(v, NOW)
  return r.ok ? 'ok' : r.code
}

describe('validateInsights', () => {
  it('accepts a valid query', () => {
    expect(validateInsights(base, NOW)).toEqual({ ok: true, q: base })
  })
  it('property breakdown -> needs_duckdb', () => {
    const r = validateInsights(q({ breakdown: 'property:plan' }), NOW)
    expect(r).toEqual({
      ok: false,
      code: 'needs_duckdb',
      message: "breakdown by property 'plan' needs DuckDB (v1)",
    })
  })
  it('malformed property key -> invalid_query', () => {
    expect(code(q({ breakdown: 'property:Plan' }))).toBe('invalid_query')
  })
  it('unique_users > 90 days -> needs_duckdb, 90 ok', () => {
    expect(code(q({ aggregation: 'unique_users', range: { lastDays: 120 } }))).toBe('needs_duckdb')
    expect(code(q({ aggregation: 'unique_users', range: { lastDays: 90 } }))).toBe('ok')
  })
  it('bucket limits', () => {
    expect(code(q({ interval: 'minute', range: { lastDays: 2 } }))).toBe('too_many_buckets')
    expect(code(q({ interval: 'minute', range: { lastDays: 1 } }))).toBe('ok')
    expect(code(q({ interval: 'minute', range: { lastDays: 0 } }))).toBe('ok')
    expect(code(q({ interval: 'hour', range: { lastDays: 90 } }))).toBe('ok')
    expect(code(q({ interval: 'hour', range: { lastDays: 120 } }))).toBe('too_many_buckets')
    // ticket says day is always OK, but 3650 days is 3651 buckets > 2500: the formula wins
    expect(code(q({ interval: 'day', range: { lastDays: 2499 } }))).toBe('ok')
    expect(code(q({ interval: 'day', range: { lastDays: 3650 } }))).toBe('too_many_buckets')
    expect(code(q({ interval: 'week', range: { lastDays: 3650 } }))).toBe('ok')
  })
  it('events rules', () => {
    const names = (n: number) => Array.from({ length: n }, (_, i) => `e${i}`)
    expect(code(q({ events: names(10) }))).toBe('ok')
    expect(code(q({ events: names(11) }))).toBe('invalid_query')
    expect(code(q({ events: [] }))).toBe('invalid_query')
    expect(code(q({ events: [''] }))).toBe('invalid_query')
    expect(code(q({ events: ['x'.repeat(256)] }))).toBe('invalid_query')
    expect(code(q({ events: ['x'.repeat(255)] }))).toBe('ok')
    expect(code(q({ events: ['a\u0000b'] }))).toBe('invalid_query')
    expect(code(q({ events: ['a\nb'] }))).toBe('invalid_query')
  })
  it('order: 11 events beats property breakdown beats unique_users beats buckets', () => {
    const e11 = Array.from({ length: 11 }, (_, i) => `e${i}`)
    expect(code(q({ events: e11, breakdown: 'property:x' }))).toBe('invalid_query')
    expect(
      code(q({ breakdown: 'property:x', aggregation: 'unique_users', range: { lastDays: 120 } })),
    ).toBe('needs_duckdb')
    expect(
      code(q({ aggregation: 'unique_users', interval: 'minute', range: { lastDays: 120 } })),
    ).toBe('needs_duckdb')
  })
  it('schema failures carry a path', () => {
    const r = validateInsights({ kind: 'insights' }, NOW)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.code).toBe('invalid_query')
      expect(r.message).toMatch(/^\/\w+: /)
    }
    const r2 = validateInsights(q({ range: { lastDays: 1.5 } }), NOW)
    expect(r2.ok === false && r2.message.startsWith('/range/lastDays: ')).toBe(true)
  })
  it('rejects extra keys, bad enums, out-of-range days, non-objects', () => {
    expect(code({ ...base, extra: 1 })).toBe('invalid_query')
    expect(code({ ...base, interval: 'month' })).toBe('invalid_query')
    expect(code({ ...base, breakdown: 'city' })).toBe('invalid_query')
    expect(code(q({ range: { lastDays: 3651 } }))).toBe('invalid_query')
    expect(code(q({ range: { lastDays: -1 } }))).toBe('invalid_query')
    expect(code(null)).toBe('invalid_query')
    expect(code('x')).toBe('invalid_query')
    expect(code([])).toBe('invalid_query')
  })
})

describe('resolveRange', () => {
  it('hour / 7 days', () => {
    expect(resolveRange({ interval: 'hour', range: { lastDays: 7 } }, NOW)).toEqual({
      startMs: 1796137200000,
      endMs: 1796745600000,
      bucketMs: 3600000,
    })
  })
  it('day / today', () => {
    expect(resolveRange({ interval: 'day', range: { lastDays: 0 } }, NOW)).toMatchObject({
      startMs: 1796688000000,
      endMs: 1796774400000,
    })
  })
  it('week buckets start on Monday 00:00 UTC', () => {
    const r = resolveRange({ interval: 'week', range: { lastDays: 0 } }, NOW)
    expect(new Date(r.startMs).toISOString()).toBe('2026-12-07T00:00:00.000Z')
    expect(new Date(r.endMs).toISOString()).toBe('2026-12-14T00:00:00.000Z')
    const r2 = resolveRange({ interval: 'week', range: { lastDays: 90 } }, NOW)
    expect(new Date(r2.startMs).getUTCDay()).toBe(1)
    expect((r2.endMs - r2.startMs) % 604_800_000).toBe(0)
  })
})
