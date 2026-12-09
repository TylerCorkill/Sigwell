import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sha256Hex } from '@analytics/db'
import { clearWriteKeyCache, lookupWriteKey } from '../src/auth/write-key-cache'
import {
  WRITE_KEY,
  basic,
  fakePipeline,
  insertKey,
  makeApp,
  makeEvent,
  post,
  resetDb,
} from './helpers'

beforeEach(async () => {
  await resetDb()
  await insertKey({ id: 'key_01JTESTWRITE000000000000AA', key: WRITE_KEY })
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

const req = () =>
  post(JSON.stringify({ batch: [makeEvent()] }), { Authorization: basic(WRITE_KEY) })

describe('write key cache', () => {
  it('serves from cache for 60 s, then sees the revocation', async () => {
    let t = 1_000_000
    const app = makeApp(fakePipeline().run, () => t)
    expect((await app(req())).status).toBe(200)

    await env.DB.prepare('UPDATE api_keys SET revoked_at = ?').bind(t).run()
    t += 59_999
    expect((await app(req())).status).toBe(200) // still cached
    t += 1 // exactly 60 s after fetch
    expect((await app(req())).status).toBe(401)
  })

  it('negatively caches unknown keys: one D1 query for 10 requests', async () => {
    const t = 5_000
    const hash = await sha256Hex('wk_live_UnknownKeyAbcdefghij01234')
    const spy = vi.spyOn(env.DB, 'prepare')
    for (let i = 0; i < 10; i++) {
      expect(await lookupWriteKey(env, hash, () => t)).toBeNull()
    }
    expect(spy).toHaveBeenCalledTimes(1)
    await lookupWriteKey(env, hash, () => t + 60_000)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('does not cache D1 errors', async () => {
    const hash = await sha256Hex(WRITE_KEY)
    const spy = vi.spyOn(env.DB, 'prepare').mockImplementationOnce(() => {
      throw new Error('boom')
    })
    await expect(lookupWriteKey(env, hash)).rejects.toThrow()
    expect(await lookupWriteKey(env, hash)).toMatchObject({ id: 'key_01JTESTWRITE000000000000AA' })
    spy.mockRestore()
  })

  it('parses allowed_origins once and maps columns', async () => {
    clearWriteKeyCache()
    const k = 'wk_test_ColumnsKeyAbcdefghij01234'
    await insertKey({
      id: 'key_01JTESTCOLUMNS0000000000AA',
      key: k,
      environment: 'development',
      allowedOrigins: '["https://a.example","https://b.example"]',
      expiresAt: 9_999_999_999_999,
    })
    expect(await lookupWriteKey(env, await sha256Hex(k))).toEqual({
      id: 'key_01JTESTCOLUMNS0000000000AA',
      projectId: 'prj_01JDEV0000000000000000TEST',
      kind: 'write',
      environment: 'development',
      allowedOrigins: ['https://a.example', 'https://b.example'],
      expiresAt: 9_999_999_999_999,
      revokedAt: null,
      rateTier: 'standard',
      hmacSecret: 'a'.repeat(64),
    })
  })

  it('evicts the oldest entry beyond 1000', async () => {
    const first = 'h0'
    const spy = vi.spyOn(env.DB, 'prepare')
    for (let i = 0; i < 1001; i++) await lookupWriteKey(env, `h${i}`, () => 1)
    spy.mockClear()
    await lookupWriteKey(env, first, () => 1) // evicted -> queries again
    expect(spy).toHaveBeenCalledTimes(1)
    spy.mockClear()
    await lookupWriteKey(env, 'h1000', () => 1) // newest still cached
    expect(spy).toHaveBeenCalledTimes(0)
  }, 30_000) // 1,001 real D1 lookups: slow on CI runners
})

describe('write key cache: project join', () => {
  it('maps projects.hmac_secret', async () => {
    const info = await lookupWriteKey(env, await sha256Hex(WRITE_KEY))
    expect(info).toMatchObject({ hmacSecret: 'a'.repeat(64) })
  })

  it('soft-deleted project: key not found (401) once the cache TTL has passed', async () => {
    let t = 1_000_000
    const app = makeApp(fakePipeline().run, () => t)
    expect((await app(req())).status).toBe(200)
    await env.DB.prepare('UPDATE projects SET deleted_at = ?').bind(t).run()
    t += 60_000
    expect((await app(req())).status).toBe(401)
  })
})
