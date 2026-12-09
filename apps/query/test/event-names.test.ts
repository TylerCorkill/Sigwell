import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { aeOk, call, mockAe, NOW, PRJ_A, PRJ_B, resetDb, seedProject } from './query-helpers'

const URL_A = `/api/projects/${PRJ_A}/event-names`
let n = 100

beforeEach(async () => {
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

describe('GET /api/projects/:id/event-names', () => {
  it('returns events in the order AE gave them, with the final SQL', async () => {
    const ae = mockAe(() =>
      aeOk([
        { event: '$page', n: 100 },
        { event: 'signed_up', n: 10 },
      ]),
    )
    const { res, body } = await call(URL_A)
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(body).toEqual({ ok: true, events: ['$page', 'signed_up'] })
    const now = Date.now()
    expect(ae.calls[0]!.sql).toBe(
      [
        'SELECT',
        '  blob1 AS event,',
        '  SUM(_sample_interval * double4) AS n',
        'FROM pulse_events_test',
        `WHERE index1 = '${PRJ_A}'`,
        '  AND double5 = 1',
        `  AND timestamp >= toDateTime(${Math.floor(now / 1000) - 31 * 86400})`,
        `  AND double1 >= ${now - 30 * 86_400_000}`,
        'GROUP BY event',
        'ORDER BY n DESC, event ASC',
        'LIMIT 500',
      ].join('\n'),
    )
  })

  it('returns [] when there are no events', async () => {
    mockAe(() => aeOk([]))
    const { body } = await call(URL_A)
    expect(body).toEqual({ ok: true, events: [] })
  })

  it('403 for a non-member, 401 signed out, 400 for a malformed id', async () => {
    const ae = mockAe(() => aeOk([]))
    expect((await call(`/api/projects/${PRJ_B}/event-names`)).res.status).toBe(403)
    expect((await call(URL_A, { token: null })).res.status).toBe(401)
    const bad = await call('/api/projects/nope/event-names')
    expect(bad.res.status).toBe(400)
    expect(bad.body.error.code).toBe('invalid_project')
    expect(ae.calls).toHaveLength(0)
  })

  it('is cached for the minute', async () => {
    const ae = mockAe(() => aeOk([{ event: 'a', n: 1 }]))
    const a = await call(URL_A)
    const b = await call(URL_A)
    expect(b.body).toEqual(a.body)
    expect(ae.calls).toHaveLength(1)
    vi.setSystemTime(Date.now() + 61_000)
    await call(URL_A)
    expect(ae.calls).toHaveLength(2)
  })

  it('maps AE errors and does not cache them', async () => {
    const ae = mockAe((i) => (i === 1 ? new Response('', { status: 429 }) : aeOk([])))
    const a = await call(URL_A)
    expect(a.res.status).toBe(503)
    expect(a.body.error.retryAfterSec).toBe(5)
    const b = await call(URL_A)
    expect(b.res.status).toBe(200)
    expect(ae.calls).toHaveLength(2)
  })
})
