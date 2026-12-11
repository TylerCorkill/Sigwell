import { describe, expect, it } from 'vitest'
import { compileInsightsAe, validateInsights, type InsightsQuery } from '../src/index'

const NOW = 1796742244250
const PRJ = 'prj_01JEXW3K8P5Q2R7T9V4M6N8B1C'
const opts = { projectId: PRJ, dataset: 'pulse_events', nowMs: NOW }

const base: InsightsQuery = {
  kind: 'insights',
  events: ['signed_up'],
  aggregation: 'total',
  breakdown: 'none',
  interval: 'day',
  range: { lastDays: 30 },
}
const q = (over: Partial<InsightsQuery>): InsightsQuery => ({ ...base, ...over })

const cases: Record<string, InsightsQuery> = {
  'total none day 30d': base,
  'total country hour 7d': q({
    events: ['signed_up', '$page'],
    breakdown: 'country',
    interval: 'hour',
    range: { lastDays: 7 },
  }),
  'unique_users none day 7d': q({ aggregation: 'unique_users', range: { lastDays: 7 } }),
  'total os week 90d': q({ breakdown: 'os', interval: 'week', range: { lastDays: 90 } }),
  'total none minute today': q({ interval: 'minute', range: { lastDays: 0 } }),
  'two events browser': q({
    events: ['$page', 'signed_up'],
    breakdown: 'browser',
    range: { lastDays: 14 },
  }),
}

describe('compileInsightsAe', () => {
  it('hour/country example is byte-identical to the ticket', () => {
    const c = compileInsightsAe(cases['total country hour 7d']!, opts)
    expect(c.sql).toBe(`SELECT
  floor(double1 / 3600000) * 3600000 AS t,
  blob1 AS event,
  blob6 AS dim,
  SUM(_sample_interval * double4) AS value,
  MAX(_sample_interval) AS max_si
FROM pulse_events
WHERE index1 = 'prj_01JEXW3K8P5Q2R7T9V4M6N8B1C'
  AND double5 = 1
  AND timestamp >= toDateTime(1796133600)
  AND double1 >= 1796137200000 AND double1 < 1796745600000
  AND blob1 IN ('signed_up', '$page')
GROUP BY t, event, dim
ORDER BY t`)
    expect(c).toMatchObject({ startMs: 1796137200000, endMs: 1796745600000, bucketMs: 3600000 })
  })

  it('total/none/day/30d', () => {
    expect(compileInsightsAe(cases['total none day 30d']!, opts).sql).toMatchInlineSnapshot(`
      "SELECT
        floor(double1 / 86400000) * 86400000 AS t,
        blob1 AS event,
        SUM(_sample_interval * double4) AS value,
        MAX(_sample_interval) AS max_si
      FROM pulse_events
      WHERE index1 = 'prj_01JEXW3K8P5Q2R7T9V4M6N8B1C'
        AND double5 = 1
        AND timestamp >= toDateTime(1794092400)
        AND double1 >= 1794096000000 AND double1 < 1796774400000
        AND blob1 IN ('signed_up')
      GROUP BY t, event
      ORDER BY t"
    `)
  })

  it('unique_users/none/day/7d', () => {
    expect(compileInsightsAe(cases['unique_users none day 7d']!, opts).sql).toMatchInlineSnapshot(`
      "SELECT
        floor(double1 / 86400000) * 86400000 AS t,
        blob1 AS event,
        COUNT(DISTINCT blob2) AS value,
        MAX(_sample_interval) AS max_si
      FROM pulse_events
      WHERE index1 = 'prj_01JEXW3K8P5Q2R7T9V4M6N8B1C'
        AND double5 = 1
        AND timestamp >= toDateTime(1796079600)
        AND double1 >= 1796083200000 AND double1 < 1796774400000
        AND blob1 IN ('signed_up')
      GROUP BY t, event
      ORDER BY t"
    `)
  })

  it('total/os/week/90d', () => {
    expect(compileInsightsAe(cases['total os week 90d']!, opts).sql).toMatchInlineSnapshot(`
      "SELECT
        floor((double1 - 345600000) / 604800000) * 604800000 + 345600000 AS t,
        blob1 AS event,
        blob8 AS dim,
        SUM(_sample_interval * double4) AS value,
        MAX(_sample_interval) AS max_si
      FROM pulse_events
      WHERE index1 = 'prj_01JEXW3K8P5Q2R7T9V4M6N8B1C'
        AND double5 = 1
        AND timestamp >= toDateTime(1788735600)
        AND double1 >= 1788739200000 AND double1 < 1797206400000
        AND blob1 IN ('signed_up')
      GROUP BY t, event, dim
      ORDER BY t"
    `)
  })

  it('total/none/minute/today', () => {
    expect(compileInsightsAe(cases['total none minute today']!, opts).sql).toMatchInlineSnapshot(`
      "SELECT
        floor(double1 / 60000) * 60000 AS t,
        blob1 AS event,
        SUM(_sample_interval * double4) AS value,
        MAX(_sample_interval) AS max_si
      FROM pulse_events
      WHERE index1 = 'prj_01JEXW3K8P5Q2R7T9V4M6N8B1C'
        AND double5 = 1
        AND timestamp >= toDateTime(1796684400)
        AND double1 >= 1796688000000 AND double1 < 1796742300000
        AND blob1 IN ('signed_up')
      GROUP BY t, event
      ORDER BY t"
    `)
  })

  it('2 events + browser breakdown', () => {
    expect(compileInsightsAe(cases['two events browser']!, opts).sql).toMatchInlineSnapshot(`
      "SELECT
        floor(double1 / 86400000) * 86400000 AS t,
        blob1 AS event,
        blob9 AS dim,
        SUM(_sample_interval * double4) AS value,
        MAX(_sample_interval) AS max_si
      FROM pulse_events
      WHERE index1 = 'prj_01JEXW3K8P5Q2R7T9V4M6N8B1C'
        AND double5 = 1
        AND timestamp >= toDateTime(1795474800)
        AND double1 >= 1795478400000 AND double1 < 1796774400000
        AND blob1 IN ('$page', 'signed_up')
      GROUP BY t, event, dim
      ORDER BY t"
    `)
  })

  it.each(Object.entries(cases))('%s is scoped to the project and layout 1', (_n, query) => {
    const { sql } = compileInsightsAe(query, opts)
    expect(sql).toContain(`index1 = '${PRJ}'`)
    expect(sql).toContain('double5 = 1')
    expect(sql.indexOf('index1 =')).toBeLessThan(sql.indexOf('double5 ='))
  })

  it('rejects a bad projectId or dataset', () => {
    expect(() => compileInsightsAe(base, { ...opts, projectId: "prj_x' OR 1=1" })).toThrow()
    expect(() => compileInsightsAe(base, { ...opts, dataset: 'a; DROP' })).toThrow()
  })

  it.each([`a'b`, `a\\'b`, `x') OR 1=1 --`, `\\`])('escapes event name %j', (name) => {
    const v = validateInsights(q({ events: [name, 'ok'] }), NOW)
    expect(v.ok).toBe(true)
    const { sql } = compileInsightsAe(q({ events: [name, 'ok'] }), opts)
    const lit = (s: string) => `'${s.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`
    expect(sql).toContain(`blob1 IN (${lit(name)}, 'ok')`)
    expect(sql.match(/ IN \(/g)).toHaveLength(1)
  })
})

// Functions the Analytics Engine SQL reference documents and that the compiler uses. AE rejects
// anything else at run time (422 "unknown function call"), and these string tests can't catch
// that, so every function call in the compiled SQL must be on this list. Add a name only after
// checking https://developers.cloudflare.com/analytics/analytics-engine/sql-reference/.
const AE_FUNCTIONS = new Set(['floor', 'sum', 'count', 'max', 'todatetime'])

describe('compileInsightsAe uses only Analytics Engine functions', () => {
  it.each(Object.entries(cases))('%s', (_name, query) => {
    const { sql } = compileInsightsAe(query, opts)
    const calls = [...sql.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)]
      .map((m) => m[1].toLowerCase())
      .filter((f) => f !== 'in')
    expect(calls.filter((f) => !AE_FUNCTIONS.has(f))).toEqual([])
  })
})
