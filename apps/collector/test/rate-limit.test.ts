import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { checkBatchResponse } from '@analytics/spec/validators'
import type { WriteKeyInfo } from '../src/auth/write-key-cache'
import { AUTH_GUARD, RATE_TIERS, type RateTier } from '../src/limits'
import { checkAuthGuard, checkRateLimit } from '../src/rate-limit'
import {
  PROJECT_ID,
  WRITE_KEY,
  basic,
  fakeLimiter,
  fakeLimiters,
  fakePipeline,
  insertKey,
  makeApp,
  makeEvent,
  post,
  resetDb,
} from './helpers'

const KEY_A = 'key_01JTESTWRITE000000000000AA'
const KEY_B = 'key_01JTESTWRITE000000000000BB'
const WRITE_KEY_B = 'wk_live_SecondKeyAbcdefghij0123456'

let logs: string[] = []

beforeEach(async () => {
  await resetDb()
  await insertKey({ id: KEY_A, key: WRITE_KEY })
  logs = []
  const sink = (s: string) => void logs.push(String(s))
  vi.spyOn(console, 'log').mockImplementation(sink)
  vi.spyOn(console, 'warn').mockImplementation(sink)
  vi.spyOn(console, 'error').mockImplementation(sink)
})

const send = (key = WRITE_KEY, headers: Record<string, string> = {}) =>
  post(JSON.stringify({ batch: [makeEvent()] }), { Authorization: basic(key), ...headers })

const setTier = (tier: RateTier) =>
  env.DB.prepare('UPDATE projects SET ingest_rate_tier = ? WHERE id = ?')
    .bind(tier, PROJECT_ID)
    .run()

function info(rateTier: RateTier): WriteKeyInfo {
  return {
    id: KEY_A,
    projectId: PROJECT_ID,
    kind: 'write',
    environment: 'production',
    allowedOrigins: [],
    expiresAt: null,
    revokedAt: null,
    rateTier,
    hmacSecret: 'a'.repeat(64),
  }
}

describe('checkRateLimit (unit)', () => {
  it.each(['low', 'standard', 'high'] as const)(
    '%s: picks its binding, keyed by key id',
    async (tier) => {
      const l = fakeLimiters()
      const res = await checkRateLimit(info(tier), { ...env, ...l.bindings } as unknown as Env)
      expect(res).toEqual({ ok: true })
      expect(l[tier].binding.limit).toHaveBeenCalledExactlyOnceWith({ key: KEY_A })
      for (const other of ['low', 'standard', 'high'] as const) {
        if (other !== tier) expect(l[other].binding.limit).not.toHaveBeenCalled()
      }
    },
  )

  it.each(['low', 'standard', 'high'] as const)('%s: success false -> not ok', async (tier) => {
    const l = fakeLimiters()
    l[tier].binding.limit.mockResolvedValue({ success: false })
    expect(await checkRateLimit(info(tier), { ...env, ...l.bindings } as unknown as Env)).toEqual({
      ok: false,
      ...RATE_TIERS[tier],
      retryAfterSec: 10,
    })
  })

  it('auth guard uses ip: prefix and AUTH_GUARD numbers', async () => {
    const l = fakeLimiters()
    l.auth.binding.limit.mockResolvedValue({ success: false })
    const res = await checkAuthGuard('203.0.113.9', { ...env, ...l.bindings } as unknown as Env)
    expect(res).toEqual({ ok: false, ...AUTH_GUARD, retryAfterSec: 10 })
    expect(l.auth.binding.limit).toHaveBeenCalledWith({ key: 'ip:203.0.113.9' })
  })
})

describe('per-key limit through POST /v1/batch', () => {
  it('standard: 100 pass, 101st is 429 with exact body and no pipeline call', async () => {
    const p = fakePipeline()
    const app = makeApp(p.run)
    for (let i = 0; i < 100; i++) expect((await app(send())).status).toBe(200)
    expect(p.calls).toHaveLength(100)

    const res = await app(send())
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('10')
    const body = await res.json()
    expect(body).toEqual({
      ok: false,
      error: {
        code: 'rate_limited',
        message: 'write key over 100 batches per 10s',
        retryable: true,
        retryAfterSec: 10,
      },
    })
    expect(checkBatchResponse(body)).toBe(true)
    expect(p.calls).toHaveLength(100)
  })

  it('low: 11th request is 429', async () => {
    await setTier('low')
    const app = makeApp(fakePipeline().run)
    for (let i = 0; i < 10; i++) expect((await app(send())).status).toBe(200)
    const res = await app(send())
    expect(res.status).toBe(429)
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe(
      'write key over 10 batches per 10s',
    )
  })

  it('high: 500 pass, 501st is 429', async () => {
    await setTier('high')
    const app = makeApp(fakePipeline().run)
    for (let i = 0; i < 500; i++) expect((await app(send())).status).toBe(200)
    expect((await app(send())).status).toBe(429)
  })

  it('counts two keys of one project separately', async () => {
    await insertKey({ id: KEY_B, key: WRITE_KEY_B })
    await setTier('low')
    const app = makeApp(fakePipeline().run)
    for (let i = 0; i < 10; i++) expect((await app(send(WRITE_KEY))).status).toBe(200)
    expect((await app(send(WRITE_KEY))).status).toBe(429)
    for (let i = 0; i < 10; i++) expect((await app(send(WRITE_KEY_B))).status).toBe(200)
    expect((await app(send(WRITE_KEY_B))).status).toBe(429)
  })

  it('a tier UPDATE applies once the 60 s key cache expires', async () => {
    let t = 1_000_000
    const app = makeApp(fakePipeline().run, () => t)
    expect((await app(send())).status).toBe(200) // caches 'standard'
    await setTier('low')
    t += 59_999
    for (let i = 0; i < 20; i++) expect((await app(send())).status).toBe(200) // still standard
    t += 1
    const l = fakeLimiters() // fresh counters: only the tier matters here
    const app2 = makeApp(fakePipeline().run, () => t, l.bindings)
    expect((await app2(send())).status).toBe(200)
    expect(l.low.binding.limit).toHaveBeenCalledTimes(1)
    expect(l.standard.binding.limit).not.toHaveBeenCalled()
  })

  it('403 origin failure and 401 do not consume per-key budget', async () => {
    await insertKey({
      id: KEY_B,
      key: WRITE_KEY_B,
      allowedOrigins: '["https://ok.example"]',
    })
    const l = fakeLimiters()
    const app = makeApp(fakePipeline().run, undefined, l.bindings)
    const res = await app(send(WRITE_KEY_B, { Origin: 'https://evil.example' }))
    expect(res.status).toBe(403)
    expect((await app(send('wk_live_NoSuchKeyAbcdefghij012345'))).status).toBe(401)
    expect(l.standard.binding.limit).not.toHaveBeenCalled()
    expect(l.standard.counts.size).toBe(0)
  })

  it('fails open when the limiter throws, with one warn', async () => {
    const l = fakeLimiters()
    l.standard.binding.limit.mockRejectedValue(new Error('down'))
    const p = fakePipeline()
    const app = makeApp(p.run, undefined, l.bindings)
    expect((await app(send())).status).toBe(200)
    expect(p.calls).toHaveLength(1)
    const warns = logs.filter((s) => s.includes('rate_limit_check_failed'))
    expect(warns).toHaveLength(1)
    expect(JSON.parse(warns[0] ?? '{}')).toMatchObject({
      writeKeyId: KEY_A,
      errorCode: 'rate_limit_unavailable',
    })
  })
})

describe('auth guard (unknown-key lookups per IP)', () => {
  const unknown = (i: number) => `wk_live_Unknown${String(i).padStart(4, '0')}Abcdefghij0123`
  const IP = '198.51.100.23'

  it('61 unknown keys from one IP: 60 x 401 (60 D1 reads), 61st x 429', async () => {
    const app = makeApp(fakePipeline().run)
    const spy = vi.spyOn(env.DB, 'prepare')
    for (let i = 0; i < 60; i++) {
      expect((await app(send(unknown(i), { 'cf-connecting-ip': IP }))).status).toBe(401)
    }
    expect(spy).toHaveBeenCalledTimes(60)
    const res = await app(send(unknown(60), { 'cf-connecting-ip': IP }))
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('10')
    const body = await res.json()
    expect(body).toEqual({
      ok: false,
      error: {
        code: 'rate_limited',
        message: 'too many unknown-key lookups from this address',
        retryable: true,
        retryAfterSec: 10,
      },
    })
    expect(checkBatchResponse(body)).toBe(true)
    expect(spy).toHaveBeenCalledTimes(60) // no D1 read for the 429

    // negative-cache hit: no guard check, still 401
    expect((await app(send(unknown(0), { 'cf-connecting-ip': IP }))).status).toBe(401)
  })

  it('a known (cached) key from the same IP still passes', async () => {
    const l = fakeLimiters()
    const app = makeApp(fakePipeline().run, undefined, l.bindings)
    expect((await app(send(WRITE_KEY, { 'cf-connecting-ip': IP }))).status).toBe(200) // miss: 1
    for (let i = 0; i < 59; i++) {
      await app(send(unknown(i), { 'cf-connecting-ip': IP })) // misses 2..60
    }
    expect(l.auth.binding.limit).toHaveBeenCalledTimes(60)
    expect((await app(send(WRITE_KEY, { 'cf-connecting-ip': IP }))).status).toBe(200) // cache hit
    expect(l.auth.binding.limit).toHaveBeenCalledTimes(60)
  })

  it('without cf-connecting-ip the guard is skipped', async () => {
    const l = fakeLimiters()
    const app = makeApp(fakePipeline().run, undefined, l.bindings)
    await app(send(unknown(1)))
    expect(l.auth.binding.limit).not.toHaveBeenCalled()
  })

  it('fails open when the auth limiter throws', async () => {
    const l = fakeLimiters()
    l.auth.binding.limit.mockRejectedValue(new Error('down'))
    const app = makeApp(fakePipeline().run, undefined, l.bindings)
    expect((await app(send(WRITE_KEY, { 'cf-connecting-ip': IP }))).status).toBe(200)
    expect(logs.filter((s) => s.includes('rate_limit_check_failed'))).toHaveLength(1)
  })

  it('never logs the IP or a key string; the key id is allowed', async () => {
    const l = fakeLimiters()
    l.standard.binding.limit.mockResolvedValue({ success: false })
    const app = makeApp(fakePipeline().run, undefined, l.bindings)
    await app(send(WRITE_KEY, { 'cf-connecting-ip': IP }))
    await app(send(unknown(1), { 'cf-connecting-ip': IP }))
    const auth = fakeLimiter(0)
    const app2 = makeApp(fakePipeline().run, undefined, {
      ...l.bindings,
      INGEST_AUTH_RL: auth.binding,
    })
    await app2(send(unknown(2), { 'cf-connecting-ip': IP }))
    const all = logs.join('\n')
    expect(all).toContain('rate_limited')
    expect(all).toContain(KEY_A)
    expect(all).not.toContain(IP)
    expect(all).not.toMatch(/\b(wk|sk)_(live|test)_/)
  })
})
