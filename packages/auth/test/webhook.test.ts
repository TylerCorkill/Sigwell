import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildApp,
  call,
  fakeLiveDo,
  makeEnv,
  resetDb,
  seedProject,
  signWebhook,
  type RevokeCall,
} from './helpers'

const app = buildApp()
const PRJ_A = 'prj_01JAAAAAAAAAAAAAAAAAAAAAAA'
const PRJ_B = 'prj_01JBBBBBBBBBBBBBBBBBBBBBBB'

async function post(
  event: unknown,
  opts: { revokes?: RevokeCall[]; fail?: boolean; sign?: Parameters<typeof signWebhook>[1] } = {},
) {
  const body = typeof event === 'string' ? event : JSON.stringify(event)
  const revokes = opts.revokes ?? []
  return call(
    app,
    '/api/webhooks/clerk',
    { method: 'POST', body, headers: await signWebhook(body, opts.sign) },
    makeEnv({ LIVE_DO: fakeLiveDo(revokes, opts.fail) }),
  )
}

const userEvent = (type: string, over: Record<string, unknown> = {}) => ({
  type,
  object: 'event',
  data: {
    id: 'user_w1',
    first_name: 'Ada',
    last_name: 'Lovelace',
    image_url: 'https://img.example/a.png',
    primary_email_address_id: 'idn_2',
    email_addresses: [
      { id: 'idn_1', email_address: 'other@example.com' },
      { id: 'idn_2', email_address: 'Ada@Example.COM' },
    ],
    ...over,
  },
})

const cacheRows = async () =>
  (await env.DB.prepare('SELECT * FROM user_cache ORDER BY user_id').all()).results

beforeEach(resetDb)

describe('signature', () => {
  it('400 invalid_signature and no D1 change for a bad signature', async () => {
    const body = JSON.stringify(userEvent('user.created'))
    const headers = await signWebhook(body)
    headers['svix-signature'] = 'v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
    const { res, body: out } = await call(
      app,
      '/api/webhooks/clerk',
      { method: 'POST', body, headers },
      makeEnv(),
    )
    expect(res.status).toBe(400)
    expect(out.error.code).toBe('invalid_signature')
    expect(await cacheRows()).toEqual([])
  })

  it('400 for missing headers, a tampered body and a wrong secret', async () => {
    const body = JSON.stringify(userEvent('user.created'))
    const noHeaders = await call(app, '/api/webhooks/clerk', { method: 'POST', body }, makeEnv())
    expect(noHeaders.res.status).toBe(400)
    const tampered = await call(
      app,
      '/api/webhooks/clerk',
      { method: 'POST', body: body + ' ', headers: await signWebhook(body) },
      makeEnv(),
    )
    expect(tampered.res.status).toBe(400)
    const wrong = await post(userEvent('user.created'), {
      sign: { secret: `whsec_${btoa('other-secret')}` },
    })
    expect(wrong.res.status).toBe(400)
    expect(await cacheRows()).toEqual([])
  })

  it('400 for a timestamp older than 5 minutes', async () => {
    const old = Math.floor(Date.now() / 1000) - 6 * 60
    const { res } = await post(userEvent('user.created'), { sign: { timestamp: old } })
    expect(res.status).toBe(400)
    expect(await cacheRows()).toEqual([])
  })

  it('needs no Origin header and no session', async () => {
    const { res } = await post(userEvent('user.created'))
    expect(res.status).toBe(200)
  })
})

describe('user.created / user.updated', () => {
  it('upserts user_cache with the lower-cased primary email; replay keeps one row', async () => {
    const before = Date.now()
    for (let i = 0; i < 2; i++) {
      const { res, body } = await post(userEvent('user.created'))
      expect(res.status).toBe(200)
      expect(body).toEqual({ ok: true })
    }
    const rows = await cacheRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      user_id: 'user_w1',
      email: 'ada@example.com',
      name: 'Ada Lovelace',
      image: 'https://img.example/a.png',
      deleted_at: null,
    })
    expect(rows[0].updated_at as number).toBeGreaterThanOrEqual(before)
  })

  it('updated changes the fields; no matching primary email -> email null, still accepted', async () => {
    await post(userEvent('user.created'))
    const { res } = await post(
      userEvent('user.updated', {
        primary_email_address_id: 'idn_nope',
        first_name: 'Augusta',
        last_name: null,
      }),
    )
    expect(res.status).toBe(200)
    expect((await cacheRows())[0]).toMatchObject({ email: null, name: 'Augusta' })
  })

  it('name is null when both names are empty', async () => {
    await post(userEvent('user.created', { first_name: null, last_name: '' }))
    expect((await cacheRows())[0].name).toBeNull()
  })
})

describe('user.deleted', () => {
  beforeEach(async () => {
    await seedProject(PRJ_A, { user_w1: 'owner', user_other: 'viewer' })
    await seedProject(PRJ_B, { user_w1: 'viewer', user_boss: 'owner' })
    await post(userEvent('user.created'))
  })

  it('removes memberships, anonymises user_cache, revokes once per former project', async () => {
    const revokes: RevokeCall[] = []
    const warn = vi.spyOn(console, 'warn')
    const { res, body } = await post(
      { type: 'user.deleted', data: { id: 'user_w1', deleted: true } },
      { revokes },
    )
    expect(res.status).toBe(200)
    expect(body).toEqual({ ok: true })

    const members = (
      await env.DB.prepare('SELECT * FROM members WHERE user_id = ?').bind('user_w1').all()
    ).results
    expect(members).toEqual([])
    expect(
      (await env.DB.prepare('SELECT count(*) AS n FROM members').first<{ n: number }>())?.n,
    ).toBe(2)
    expect((await cacheRows())[0]).toMatchObject({
      user_id: 'user_w1',
      email: null,
      name: null,
      image: null,
    })
    expect((await cacheRows())[0].deleted_at).toBeTypeOf('number')
    expect(revokes.sort((a, b) => a.projectId.localeCompare(b.projectId))).toEqual([
      { projectId: PRJ_A, userId: 'user_w1' },
      { projectId: PRJ_B, userId: 'user_w1' },
    ])
    // PRJ_A had user_w1 as its only owner
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"project_without_owner"'))
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining(PRJ_B))
  })

  it('a later user.updated does not resurrect the user', async () => {
    await post({ type: 'user.deleted', data: { id: 'user_w1' } })
    const before = (await cacheRows())[0]
    await post(userEvent('user.updated'))
    await post(userEvent('user.created'))
    expect((await cacheRows())[0]).toEqual(before)
  })

  it('revokes pats, and writes a tombstone for a user with no row and no memberships', async () => {
    await env.DB.prepare(
      `INSERT INTO api_keys (id, kind, user_id, hash, key_prefix, created_at) VALUES ('key_01JPAT', 'pat', 'user_ghost', ?, 'pat_xxxxxxxx', 1)`,
    )
      .bind('a'.repeat(64))
      .run()
    const revokes: RevokeCall[] = []
    const { res } = await post({ type: 'user.deleted', data: { id: 'user_ghost' } }, { revokes })
    expect(res.status).toBe(200)
    expect(revokes).toEqual([])
    const pat = await env.DB.prepare(
      `SELECT revoked_at FROM api_keys WHERE id = 'key_01JPAT'`,
    ).first<{
      revoked_at: number | null
    }>()
    expect(pat?.revoked_at).toBeTypeOf('number')
    const ghost = (await cacheRows()).find((r) => r.user_id === 'user_ghost')
    expect(ghost).toMatchObject({ email: null, name: null, image: null })
    expect(ghost?.deleted_at).toBeTypeOf('number')
    await post(userEvent('user.updated', { id: 'user_ghost' }))
    expect((await cacheRows()).find((r) => r.user_id === 'user_ghost')?.email).toBeNull()
  })

  it('replay keeps the first deleted_at and still answers 200', async () => {
    await post({ type: 'user.deleted', data: { id: 'user_w1' } })
    const first = (await cacheRows())[0].deleted_at
    await new Promise((r) => setTimeout(r, 5))
    const { res } = await post({ type: 'user.deleted', data: { id: 'user_w1' } })
    expect(res.status).toBe(200)
    expect((await cacheRows())[0].deleted_at).toBe(first)
  })

  it('a revoke failure (DO without revoke yet) is logged, answer stays 200', async () => {
    const err = vi.spyOn(console, 'error')
    const { res } = await post({ type: 'user.deleted', data: { id: 'user_w1' } }, { fail: true })
    expect(res.status).toBe(200)
    expect(err).toHaveBeenCalledWith(expect.stringContaining('live_revoke_failed'))
  })

  it('D1 failure -> 500 and no revoke', async () => {
    const revokes: RevokeCall[] = []
    const failing = {
      prepare: (q: string) => env.DB.prepare(q),
      batch: async () => {
        throw new Error('D1 down')
      },
    } as unknown as D1Database
    const body = JSON.stringify({ type: 'user.deleted', data: { id: 'user_w1' } })
    const { res, body: out } = await call(
      app,
      '/api/webhooks/clerk',
      { method: 'POST', body, headers: await signWebhook(body) },
      makeEnv({ DB: failing, LIVE_DO: fakeLiveDo(revokes) }),
    )
    expect(res.status).toBe(500)
    expect(out.error.retryable).toBe(true)
    expect(revokes).toEqual([])
    expect(
      (
        await env.DB.prepare('SELECT count(*) AS n FROM members WHERE user_id = ?')
          .bind('user_w1')
          .first<{ n: number }>()
      )?.n,
    ).toBe(2)
  })
})

describe('session.revoked / session.ended', () => {
  it.each(['session.revoked', 'session.ended'])(
    '%s revokes per project, no D1 writes',
    async (type) => {
      await seedProject(PRJ_A, { user_w1: 'viewer' })
      await seedProject(PRJ_B, { user_w1: 'owner' })
      await post(userEvent('user.created'))
      const members = (await env.DB.prepare('SELECT * FROM members').all()).results
      const cache = await cacheRows()
      const revokes: RevokeCall[] = []
      const { res, body } = await post(
        { type, data: { id: 'sess_1', user_id: 'user_w1' } },
        { revokes },
      )
      expect(res.status).toBe(200)
      expect(body).toEqual({ ok: true })
      expect(revokes).toHaveLength(2)
      expect(new Set(revokes.map((r) => r.projectId))).toEqual(new Set([PRJ_A, PRJ_B]))
      expect((await env.DB.prepare('SELECT * FROM members').all()).results).toEqual(members)
      expect(await cacheRows()).toEqual(cache)
    },
  )

  it('no memberships: nothing to do, still 200', async () => {
    const revokes: RevokeCall[] = []
    const { res } = await post(
      { type: 'session.ended', data: { user_id: 'user_nobody' } },
      { revokes },
    )
    expect(res.status).toBe(200)
    expect(revokes).toEqual([])
  })
})

describe('other events', () => {
  it('unknown type -> 200 ignored', async () => {
    const { res, body } = await post({ type: 'organization.created', data: { id: 'org_1' } })
    expect(res.status).toBe(200)
    expect(body).toEqual({ ok: true, ignored: true })
    expect(await cacheRows()).toEqual([])
  })
})
