import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { floorBucket } from '@analytics/query-spec'
import {
  aeOk,
  call,
  fakeLiveDo,
  makeEnv,
  mockAe,
  NOW,
  PRJ_A,
  PRJ_B,
  resetDb,
  seedProject,
  type RollupCall,
  type RollupRow,
} from './query-helpers'

let n = 0
const Q = `/api/query?project=${PRJ_A}`
const base = {
  kind: 'insights',
  events: ['signed_up'],
  aggregation: 'total',
  breakdown: 'none',
  interval: 'day',
  range: { lastDays: 30 },
}

beforeEach(async () => {
  // A fresh minute per test so the (persistent) Cache API never leaks between tests.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW + ++n * 120_000)
  await resetDb()
  await seedProject(PRJ_A, { user_test1: 'viewer' })
  await seedProject(PRJ_B, { user_other: 'owner' })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const aeRow = (t: number, value: number, max_si = 1, extra: object = {}) => ({
  t,
  event: 'signed_up',
  value,
  max_si,
  ...extra,
})

describe('auth chain', () => {
  it('401 when signed out', async () => {
    const { res, body } = await call(Q, { json: base, token: null })
    expect(res.status).toBe(401)
    expect(body.error.code).toBe('unauthorized')
  })
  it('403 for a non-member', async () => {
    const ae = mockAe(() => aeOk([]))
    const { res } = await call(`/api/query?project=${PRJ_B}`, { json: base })
    expect(res.status).toBe(403)
    expect(ae.calls).toHaveLength(0)
  })
  it('403 origin_not_allowed without Origin', async () => {
    const { res, body } = await call(Q, { json: base, origin: null })
    expect(res.status).toBe(403)
    expect(body.error.code).toBe('origin_not_allowed')
  })
  it('400 invalid_project without ?project=', async () => {
    const { res, body } = await call('/api/query', { json: base })
    expect(res.status).toBe(400)
    expect(body.error.code).toBe('invalid_project')
  })
  it('429 rate_limited with retryAfterSec 60', async () => {
    const env = makeEnv({ API_RATE_LIMITER: { limit: async () => ({ success: false }) } })
    const { res, body } = await call(Q, { json: base }, env)
    expect(res.status).toBe(429)
    expect(body.error).toMatchObject({ code: 'rate_limited', retryAfterSec: 60 })
    expect(res.headers.get('Retry-After')).toBe('60')
  })
})

describe('AE engine', () => {
  it('answers a 30-day query with ok, meta and the project filter from ?project=', async () => {
    const day = floorBucket(Date.now() - 86_400_000, 'day')
    const ae = mockAe(() => aeOk([aeRow(day, 5)], 64))
    const { res, body } = await call(Q, { json: base })
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(body.ok).toBe(true)
    expect(body.timestamps).toHaveLength(31)
    expect(body.series).toHaveLength(1)
    expect(body.series[0].data.reduce((a: number, b: number) => a + b, 0)).toBe(5)
    expect(body.meta).toMatchObject({
      engine: 'ae',
      sampled: false,
      cached: false,
      rowsRead: 64,
    })
    expect(typeof body.meta.latencyMs).toBe('number')
    expect(body.meta.sql).toContain(`index1 = '${PRJ_A}'`)
    expect(ae.calls).toHaveLength(1)
    expect(ae.calls[0]!.sql).toBe(body.meta.sql)
    expect(ae.calls[0]!.auth).toBe('Bearer tok')
    expect(ae.calls[0]!.url).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acct/analytics_engine/sql',
    )
  })

  it('rejects a projectId key in the body without calling AE', async () => {
    const ae = mockAe(() => aeOk([]))
    const { res, body } = await call(Q, { json: { ...base, projectId: PRJ_B } })
    expect(res.status).toBe(400)
    expect(body.error.code).toBe('invalid_query')
    expect(ae.calls).toHaveLength(0)
  })

  it('lastDays 90 uses AE, 91 uses the rollup', async () => {
    const ae = mockAe(() => aeOk([]))
    const calls: RollupCall[] = []
    const env = makeEnv({ LIVE_DO: fakeLiveDo(calls) })
    const a = await call(Q, { json: { ...base, range: { lastDays: 90 } } }, env)
    expect(a.body.meta.engine).toBe('ae')
    const b = await call(Q, { json: { ...base, range: { lastDays: 91 } } }, env)
    expect(b.body.meta.engine).toBe('do_rollup')
    expect(ae.calls).toHaveLength(1)
    expect(calls).toHaveLength(1)
  })

  it('sets sampled when any max_si > 1', async () => {
    const day = floorBucket(Date.now(), 'day')
    mockAe(() => aeOk([aeRow(day, 2, 1), aeRow(day - 86_400_000, 3, 4)]))
    const { body } = await call(Q, { json: base })
    expect(body.meta.sampled).toBe(true)
  })
})

describe('cache', () => {
  it('serves the second identical query from cache, keeping the stored meta', async () => {
    const ae = mockAe(() => aeOk([], 7))
    const first = await call(Q, { json: base })
    const second = await call(Q, { json: { ...base } })
    expect(ae.calls).toHaveLength(1)
    expect(first.body.meta.cached).toBe(false)
    expect(second.body.meta.cached).toBe(true)
    expect(second.res.headers.get('Cache-Control')).toBe('private, no-store')
    expect({ ...second.body.meta, cached: 0, latencyMs: 0 }).toEqual({
      ...first.body.meta,
      cached: 0,
      latencyMs: 0,
    })
    expect(second.body.timestamps).toEqual(first.body.timestamps)
  })

  it('key order in the body does not matter', async () => {
    const ae = mockAe(() => aeOk([]))
    await call(Q, { json: base })
    const reordered = Object.fromEntries(Object.entries(base).reverse())
    const r = await call(Q, { json: reordered })
    expect(r.body.meta.cached).toBe(true)
    expect(ae.calls).toHaveLength(1)
  })

  it('misses for a changed spec and for another project', async () => {
    const ae = mockAe(() => aeOk([]))
    await call(Q, { json: base })
    await call(Q, { json: { ...base, range: { lastDays: 7 } } })
    expect(ae.calls).toHaveLength(2)
    await seedProject('prj_01JCCCCCCCCCCCCCCCCCCCCCCC', { user_test1: 'viewer' })
    const other = await call('/api/query?project=prj_01JCCCCCCCCCCCCCCCCCCCCCCC', { json: base })
    expect(other.body.meta.cached).toBe(false)
    expect(ae.calls).toHaveLength(3)
  })

  it('misses in the next minute', async () => {
    const ae = mockAe(() => aeOk([]))
    await call(Q, { json: base })
    vi.setSystemTime(Date.now() + 61_000)
    const r = await call(Q, { json: base })
    expect(r.body.meta.cached).toBe(false)
    expect(ae.calls).toHaveLength(2)
  })

  it('still answers 200 when caches.default.match throws', async () => {
    mockAe(() => aeOk([]))
    vi.spyOn(caches.default, 'match').mockRejectedValue(new Error('cache down'))
    const { res, body } = await call(Q, { json: base })
    expect(res.status).toBe(200)
    expect(body.meta.cached).toBe(false)
  })

  it('still answers 200 when caches.default.put rejects', async () => {
    mockAe(() => aeOk([]))
    vi.spyOn(caches.default, 'put').mockRejectedValue(new Error('cache down'))
    const { res } = await call(Q, { json: base })
    expect(res.status).toBe(200)
  })

  it('never caches errors', async () => {
    const ae = mockAe((i) => (i === 1 ? new Response('boom', { status: 500 }) : aeOk([])))
    const a = await call(Q, { json: base })
    expect(a.res.status).toBe(502)
    const b = await call(Q, { json: base })
    expect(b.res.status).toBe(200)
    expect(ae.calls).toHaveLength(2)
    const bad = { ...base, kind: 'funnel' }
    expect((await call(Q, { json: bad })).res.status).toBe(422)
    expect((await call(Q, { json: bad })).res.status).toBe(422)
  })
})

describe('rollup engine', () => {
  const rows: RollupRow[] = []
  const long = { ...base, range: { lastDays: 120 } }

  it('120-day total/day/country goes to readRollupDay, not AE', async () => {
    const ae = mockAe(() => aeOk([]))
    const calls: RollupCall[] = []
    const day = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10)
    const env = makeEnv({
      LIVE_DO: fakeLiveDo(calls, [
        { day, event: 'signed_up', country: 'US', count: 2.5 },
        { day, event: 'signed_up', country: 'DE', count: 1 },
      ]),
    })
    const { res, body } = await call(Q, { json: { ...long, breakdown: 'country' } }, env)
    expect(res.status).toBe(200)
    expect(ae.calls).toHaveLength(0)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.projectId).toBe(PRJ_A)
    const toDay = new Date(Date.now()).toISOString().slice(0, 10)
    const fromDay = new Date(Date.now() - 120 * 86_400_000).toISOString().slice(0, 10)
    expect(calls[0]!.q).toEqual({
      fromDay,
      toDay,
      events: ['signed_up'],
      byCountry: true,
    })
    expect(body.meta).toMatchObject({ engine: 'do_rollup', sampled: false, rowsRead: null })
    expect(body.meta.sql).toBe(`rollup_day events=signed_up days=${fromDay}..${toDay} by=country`)
    expect(body.timestamps).toHaveLength(121)
    expect(body.series.map((s: { label: string }) => s.label)).toEqual(['US', 'DE'])
    expect(body.series[0].data.reduce((a: number, b: number) => a + b, 0)).toBe(2.5)
  })

  it('maps an empty country to "(none)"', async () => {
    const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
    const env = makeEnv({
      LIVE_DO: fakeLiveDo([], [{ day, event: 'signed_up', country: '', count: 4 }]),
    })
    const { body } = await call(Q, { json: { ...long, breakdown: 'country' } }, env)
    expect(body.series[0].label).toBe('(none)')
  })

  it('week interval sums days into Monday buckets', async () => {
    const monday = floorBucket(Date.now() - 30 * 86_400_000, 'week')
    const d = (i: number) => new Date(monday + i * 86_400_000).toISOString().slice(0, 10)
    const env = makeEnv({
      LIVE_DO: fakeLiveDo(
        [],
        [
          { day: d(0), event: 'signed_up', count: 1 },
          { day: d(1), event: 'signed_up', count: 2 },
          { day: d(6), event: 'signed_up', count: 4 },
          { day: d(7), event: 'signed_up', count: 8 },
        ],
      ),
    })
    const { body } = await call(Q, { json: { ...long, interval: 'week' } }, env)
    const i = body.timestamps.indexOf(monday / 1000)
    expect(i).toBeGreaterThanOrEqual(0)
    expect(body.series[0].data[i]).toBe(7)
    expect(body.series[0].data[i + 1]).toBe(8)
    expect(body.series[0].data.reduce((a: number, b: number) => a + b, 0)).toBe(15)
    expect(body.timestamps[1] - body.timestamps[0]).toBe(604_800)
  })

  it('120-day hour is 400, os breakdown and unique_users are 422', async () => {
    const calls: RollupCall[] = []
    const env = makeEnv({ LIVE_DO: fakeLiveDo(calls) })
    // 120 days of hours also exceeds the bucket limit; use a 91-day range that does not.
    const hour = await call(Q, { json: { ...long, interval: 'hour' } }, env)
    expect(hour.res.status).toBe(400)
    const short = await call(
      Q,
      { json: { ...base, range: { lastDays: 91 }, interval: 'hour' } },
      env,
    )
    expect(short.res.status).toBe(400)
    expect(short.body.error).toMatchObject({
      code: 'invalid_query',
      message: 'ranges over 90 days support day or week intervals',
    })
    const os = await call(Q, { json: { ...long, breakdown: 'os' } }, env)
    expect(os.res.status).toBe(422)
    expect(os.body.error.code).toBe('needs_duckdb')
    const uu = await call(Q, { json: { ...long, aggregation: 'unique_users' } }, env)
    expect(uu.res.status).toBe(422)
    expect(uu.body.error.code).toBe('needs_duckdb')
    expect(calls).toHaveLength(0)
    void rows
  })

  it('503 with retryAfterSec 5 when the DO throws', async () => {
    const env = makeEnv({ LIVE_DO: fakeLiveDo([], [], true) })
    const { res, body } = await call(Q, { json: long }, env)
    expect(res.status).toBe(503)
    expect(body.error).toMatchObject({ code: 'unavailable', retryable: true, retryAfterSec: 5 })
  })
})

describe('input errors', () => {
  it('funnel and retention are 422 needs_duckdb', async () => {
    for (const kind of ['funnel', 'retention']) {
      const { res, body } = await call(Q, { json: { kind } })
      expect(res.status).toBe(422)
      expect(body.error.code).toBe('needs_duckdb')
    }
  })
  it('unknown kind, invalid body and non-JSON are 400 invalid_query', async () => {
    for (const payload of [{ kind: 'nope' }, { ...base, events: [] }, [1], null]) {
      const { res, body } = await call(Q, { json: payload })
      expect(res.status).toBe(400)
      expect(body.error.code).toBe('invalid_query')
    }
    const { res, body } = await call(Q, { method: 'POST', body: '{not json' })
    expect(res.status).toBe(400)
    expect(body.error.code).toBe('invalid_query')
  })
  it('too_many_buckets is 400', async () => {
    const { res, body } = await call(Q, {
      json: { ...base, interval: 'minute', range: { lastDays: 30 } },
    })
    expect(res.status).toBe(400)
    expect(body.error.code).toBe('too_many_buckets')
  })
  it('a 17 KB body is 400', async () => {
    const ae = mockAe(() => aeOk([]))
    const { res, body } = await call(Q, {
      method: 'POST',
      body: JSON.stringify({ ...base, pad: 'x'.repeat(17_000) }),
    })
    expect(res.status).toBe(400)
    expect(body.error).toMatchObject({ code: 'invalid_query', message: 'body too large' })
    expect(ae.calls).toHaveLength(0)
  })
})

describe('AE upstream errors', () => {
  it.each([
    ['429', () => new Response('slow down', { status: 429 })],
    [
      'timeout',
      () => {
        throw new DOMException('timed out', 'TimeoutError')
      },
    ],
    [
      'network',
      () => {
        throw new TypeError('fetch failed')
      },
    ],
  ])('%s -> 503 unavailable, Retry-After 5', async (_n, reply) => {
    mockAe(reply)
    const { res, body } = await call(Q, { json: base })
    expect(res.status).toBe(503)
    expect(body.error).toMatchObject({ code: 'unavailable', retryable: true, retryAfterSec: 5 })
    expect(res.headers.get('Retry-After')).toBe('5')
  })

  it.each([
    [500, true],
    [401, false],
    [403, false],
    [400, false],
  ])('HTTP %i -> 502 upstream_error retryable=%s', async (status, retryable) => {
    mockAe(() => new Response('nope', { status }))
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { res, body } = await call(Q, { json: base })
    expect(res.status).toBe(502)
    expect(body.error).toMatchObject({ code: 'upstream_error', retryable })
    const logged = String(err.mock.calls[0]?.[0])
    expect(logged).toContain(
      status === 401 || status === 403 ? 'ae_token_rejected' : 'ae_query_failed',
    )
  })

  it('200 with {} or a non-JSON body -> 502 retryable', async () => {
    mockAe(() => new Response('{}', { status: 200 }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const a = await call(Q, { json: base })
    expect(a.res.status).toBe(502)
    expect(a.body.error.retryable).toBe(true)
    vi.restoreAllMocks()
    mockAe(() => new Response('<html>', { status: 200 }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const b = await call(Q, { json: { ...base, range: { lastDays: 7 } } })
    expect(b.res.status).toBe(502)
  })
})
