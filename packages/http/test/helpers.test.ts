import { readFileSync, readdirSync } from 'node:fs'
import Ajv2020 from 'ajv/dist/2020.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Router, checkOrigin, cors, jsonError, originCheck, rateLimit } from '../src/index'
import type { ErrorSpec } from '../src/index'

const exec = { waitUntil() {} }
const req = (path: string, init?: RequestInit) =>
  new Request(`https://ingest.example.com${path}`, init)
const spec = new URL('../../spec/', import.meta.url)

const ajv = new Ajv2020({ strict: false })
const schema = JSON.parse(readFileSync(new URL('schema/batch-response.schema.json', spec), 'utf8'))
ajv.addSchema(schema, 'br')
const validFailed = ajv.compile({ $ref: 'br#/$defs/failed' })

afterEach(() => vi.restoreAllMocks())

describe('jsonError vs spec examples', () => {
  const dir = new URL('examples/responses/', spec)
  const files = readdirSync(dir).filter((f) => /^(401|413|429|503)-/.test(f))
  it('finds the four error files', () => expect(files).toHaveLength(4))
  for (const f of files) {
    it(f, async () => {
      const ex = JSON.parse(readFileSync(new URL(f, dir), 'utf8'))
      const e = ex.body.error
      const res = jsonError({ status: ex.status, ...e } as ErrorSpec)
      expect(res.status).toBe(ex.status)
      expect(res.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
      expect(res.headers.get('Retry-After')).toBe(ex.headers['Retry-After'] ?? null)
      const body = await res.json()
      expect(body).toEqual(ex.body)
      expect(validFailed(body), JSON.stringify(validFailed.errors)).toBe(true)
    })
  }
  it('default retryable and exact 429 body', async () => {
    const res = jsonError({
      status: 429,
      code: 'rate_limited',
      message: 'project over 50 batches/s',
      retryAfterSec: 30,
    })
    expect(await res.text()).toBe(
      '{"ok":false,"error":{"code":"rate_limited","message":"project over 50 batches/s","retryable":true,"retryAfterSec":30}}',
    )
    expect((await jsonError({ status: 400, code: 'x', message: 'y' }).json()).error.retryable).toBe(
      false,
    )
    expect((await jsonError({ status: 502, code: 'x', message: 'y' }).json()).error.retryable).toBe(
      true,
    )
  })
})

describe('cors', () => {
  const app = new Router()
  const handler = vi.fn(() => new Response('ok'))
  app.use(cors())
  app.post('/v1/batch', handler)

  it('answers preflight without calling the handler', async () => {
    const res = await app.fetch(
      req('/v1/batch', { method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'POST' } }),
      {},
      exec,
    )
    expect(res.status).toBe(204)
    expect(await res.text()).toBe('')
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    expect(res.headers.get('Access-Control-Allow-Methods')).toBe('POST, OPTIONS')
    expect(res.headers.get('Access-Control-Allow-Headers')).toBe(
      'Authorization, Content-Type, Content-Encoding',
    )
    expect(res.headers.get('Access-Control-Max-Age')).toBe('86400')
    expect(res.headers.get('X-Request-Id')).toBeTruthy()
    expect(handler).not.toHaveBeenCalled()
  })

  it('decorates normal, 404 and 405 responses; never sets credentials', async () => {
    for (const r of [
      await app.fetch(req('/v1/batch', { method: 'POST' }), {}, exec),
      await app.fetch(req('/nope'), {}, exec),
      await app.fetch(req('/v1/batch'), {}, exec),
    ]) {
      expect(r.headers.get('Access-Control-Allow-Origin')).toBe('*')
      expect(r.headers.get('Access-Control-Expose-Headers')).toBe('Retry-After, X-Request-Id')
      expect(r.headers.has('Access-Control-Allow-Credentials')).toBe(false)
    }
  })

  it('maxAgeSec', async () => {
    const a = new Router().use(cors({ maxAgeSec: 60 }))
    const res = await a.fetch(
      req('/', { method: 'OPTIONS', headers: { 'Access-Control-Request-Method': 'POST' } }),
      {},
      exec,
    )
    expect(res.headers.get('Access-Control-Max-Age')).toBe('60')
  })
})

describe('checkOrigin', () => {
  const post = (origin?: string) =>
    req('/', { method: 'POST', headers: origin === undefined ? {} : { Origin: origin } })
  const L = ['http://localhost:5173']

  it('fails closed with no allowed origins', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = checkOrigin(post('http://localhost:5173'), [undefined])
    expect(res?.status).toBe(403)
    expect(checkOrigin(post('x'), ['', null])?.status).toBe(403)
    expect(spy.mock.calls.length).toBeLessThanOrEqual(1)
  })
  it('passes safe methods and exact matches', () => {
    expect(checkOrigin(req('/'), [undefined])).toBeNull()
    expect(checkOrigin(req('/', { method: 'HEAD' }), L)).toBeNull()
    expect(checkOrigin(post('http://localhost:5173'), L)).toBeNull()
  })
  it('rejects everything else', async () => {
    for (const o of [undefined, 'https://evil.example', 'http://localhost:5173/', 'null']) {
      const res = checkOrigin(post(o), L)
      expect(res?.status).toBe(403)
      const body = await res!.json()
      expect(body.error.code).toBe('origin_not_allowed')
      expect(body.error.message).toBe(`origin ${o ?? 'missing'} is not allowed`)
      expect(validFailed(body)).toBe(true)
    }
  })
  it('middleware with skip', async () => {
    const app = new Router<{ APP_ORIGIN: string }>()
    app.use(
      originCheck((ctx) => [ctx.env.APP_ORIGIN], { skip: (ctx) => ctx.url.pathname === '/hook' }),
    )
    app.post('/hook', () => new Response('hook'))
    app.post('/api', () => new Response('api'))
    const env = { APP_ORIGIN: 'http://localhost:5173' }
    expect((await app.fetch(req('/hook', { method: 'POST' }), env, exec)).status).toBe(200)
    expect((await app.fetch(req('/api', { method: 'POST' }), env, exec)).status).toBe(403)
    const good = req('/api', { method: 'POST', headers: { Origin: env.APP_ORIGIN } })
    expect((await app.fetch(good, env, exec)).status).toBe(200)
  })
})

describe('rateLimit', () => {
  it('allows and limits', async () => {
    expect(
      await rateLimit({ limit: async () => ({ success: true }) }, 'k', { retryAfterSec: 30 }),
    ).toBeNull()
    const res = await rateLimit({ limit: async () => ({ success: false }) }, 'k', {
      retryAfterSec: 30,
    })
    expect(res?.status).toBe(429)
    expect(res?.headers.get('Retry-After')).toBe('30')
    const body = await res!.json()
    expect(body.error).toMatchObject({ code: 'rate_limited', retryable: true, retryAfterSec: 30 })
    expect(validFailed(body)).toBe(true)
  })
  it('warns once when binding missing', async () => {
    vi.resetModules()
    const { rateLimit: rl } = await import('../src/rate-limit')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await rl(undefined, 'k', { retryAfterSec: 1 })).toBeNull()
    expect(await rl(undefined, 'k', { retryAfterSec: 1 })).toBeNull()
    expect(warn).toHaveBeenCalledTimes(1)
  })
  it('fails open when binding throws, redacting the key', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const binding = {
      limit: async () => {
        throw new Error('down')
      },
    }
    expect(await rateLimit(binding, 'wk:0123456789abcdef', { retryAfterSec: 1 })).toBeNull()
    expect(String(err.mock.calls[0][0])).not.toContain('0123456789abcdef')
  })
})
