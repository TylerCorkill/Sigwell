import { describe, expect, it, vi } from 'vitest'
import { HttpError, Router, cors, json, getRequestId, withHeaders } from '../src/index'
import type { Middleware } from '../src/index'

const exec = { waitUntil() {} }
const req = (path: string, init?: RequestInit) =>
  new Request(`https://ingest.example.com${path}`, init)
const ok = () => json({ ok: true })

describe('routing', () => {
  it('decodes params', async () => {
    const app = new Router()
    let got: Record<string, string> = {}
    app.get('/api/projects/:projectId/members', (ctx) => {
      got = ctx.params
      return ok()
    })
    expect((await app.fetch(req('/api/projects/prj_123/members?x=1'), {}, exec)).status).toBe(200)
    expect(got.projectId).toBe('prj_123')
    await app.fetch(req('/api/projects/a%2Fb/members'), {}, exec)
    expect(got.projectId).toBe('a/b')
  })

  it('400 on malformed escape', async () => {
    const app = new Router()
    app.get('/p/:id', ok)
    const res = await app.fetch(req('/p/%E0%A4%A'), {}, exec)
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toMatchObject({
      code: 'bad_request',
      message: 'malformed path',
      retryable: false,
    })
  })

  it('wildcard is raw and needs content', async () => {
    const app = new Router()
    let star = ''
    app.get('/api/archive/*', (ctx) => {
      star = ctx.params['*']
      return ok()
    })
    const key = 'project_id=prj_1/dt=2026-12-08/events.parquet'
    expect((await app.fetch(req(`/api/archive/${key}`), {}, exec)).status).toBe(200)
    expect(star).toBe(key)
    await app.fetch(req('/api/archive/a%2Fb'), {}, exec)
    expect(star).toBe('a%2Fb')
    expect((await app.fetch(req('/api/archive/'), {}, exec)).status).toBe(404)
    expect((await app.fetch(req('/api/archive'), {}, exec)).status).toBe(404)
  })

  it('wildcard may follow params', async () => {
    const app = new Router()
    let p: Record<string, string> = {}
    app.get('/a/:id/*', (ctx) => {
      p = ctx.params
      return ok()
    })
    await app.fetch(req('/a/x%20y/b/c'), {}, exec)
    expect(p).toEqual({ id: 'x y', '*': 'b/c' })
  })

  it('rejects bad patterns', () => {
    const app = new Router()
    for (const bad of ['/a/*/b', '/:/x', '/:id/:id', 'a/b']) {
      expect(() => app.get(bad, ok)).toThrow(/bad route pattern/)
    }
  })

  it('404, trailing slash, case sensitivity', async () => {
    const app = new Router()
    app.post('/v1/batch', ok)
    const res = await app.fetch(req('/nope'), {}, exec)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({
      ok: false,
      error: { code: 'not_found', message: 'no route', retryable: false },
    })
    expect((await app.fetch(req('/v1/batch/', { method: 'POST' }), {}, exec)).status).toBe(404)
    expect((await app.fetch(req('/V1/batch', { method: 'POST' }), {}, exec)).status).toBe(404)
  })

  it('405 with Allow', async () => {
    const app = new Router()
    app.post('/v1/batch', ok)
    app.get('/both', ok)
    app.post('/both', ok)
    const res = await app.fetch(req('/v1/batch'), {}, exec)
    expect(res.status).toBe(405)
    expect(res.headers.get('Allow')).toBe('POST, OPTIONS')
    expect((await res.json()).error).toMatchObject({
      code: 'method_not_allowed',
      message: 'use POST',
    })
    const both = await app.fetch(req('/both', { method: 'DELETE' }), {}, exec)
    expect(both.headers.get('Allow')).toBe('GET, HEAD, POST, OPTIONS')
    expect((await both.json()).error.message).toBe('use GET, POST')
  })

  it('HEAD runs GET routes with empty body; 405 on POST-only', async () => {
    const app = new Router()
    app.get('/g', () => new Response('hello', { status: 201, headers: { 'X-A': '1' } }))
    app.post('/p', ok)
    const h = await app.fetch(req('/g', { method: 'HEAD' }), {}, exec)
    expect(h.status).toBe(201)
    expect(h.headers.get('X-A')).toBe('1')
    expect(await h.text()).toBe('')
    const p = await app.fetch(req('/p', { method: 'HEAD' }), {}, exec)
    expect(p.status).toBe(405)
    expect(p.headers.get('Allow')).toBe('POST, OPTIONS')
    expect(await p.text()).toBe('')
    const n = await app.fetch(req('/zzz', { method: 'HEAD' }), {}, exec)
    expect(n.status).toBe(404)
    expect(await n.text()).toBe('')
  })

  it('automatic and explicit OPTIONS', async () => {
    const app = new Router()
    app.post('/v1/batch', ok)
    app.options('/explicit', () => new Response('custom', { status: 200 }))
    const auto = await app.fetch(req('/v1/batch', { method: 'OPTIONS' }), {}, exec)
    expect(auto.status).toBe(204)
    expect(auto.headers.get('Allow')).toBe('POST, OPTIONS')
    expect((await app.fetch(req('/x', { method: 'OPTIONS' }), {}, exec)).status).toBe(404)
    expect(await (await app.fetch(req('/explicit', { method: 'OPTIONS' }), {}, exec)).text()).toBe(
      'custom',
    )
  })
})

describe('middleware', () => {
  it('runs global -> route -> handler, can short-circuit and modify responses', async () => {
    const log: string[] = []
    const mk =
      (n: string): Middleware =>
      async (_c, next) => {
        log.push(`${n}>`)
        const r = await next()
        log.push(`<${n}`)
        return r
      }
    const app = new Router()
    app.use(mk('g1'))
    app.use(mk('g2'))
    app.get('/x', mk('r1'), mk('r2'), () => {
      log.push('handler')
      return ok()
    })
    await app.fetch(req('/x'), {}, exec)
    expect(log).toEqual(['g1>', 'g2>', 'r1>', 'r2>', 'handler', '<r2', '<r1', '<g2', '<g1'])

    const handler = vi.fn(ok)
    const app2 = new Router()
    app2.use((_c, next) => next().then((r) => withHeaders(r, { 'X-Mod': 'yes' })))
    app2.get('/x', () => new Response('denied', { status: 418 }), handler)
    const res = await app2.fetch(req('/x'), {}, exec)
    expect(res.status).toBe(418)
    expect(res.headers.get('X-Mod')).toBe('yes')
    expect(handler).not.toHaveBeenCalled()
  })

  it('global middleware wraps 404/405', async () => {
    const app = new Router()
    app.use(async (_c, next) => withHeaders(await next(), { 'X-G': '1' }))
    app.post('/p', ok)
    expect((await app.fetch(req('/nope'), {}, exec)).headers.get('X-G')).toBe('1')
    expect((await app.fetch(req('/p'), {}, exec)).headers.get('X-G')).toBe('1')
  })
})

describe('errors', () => {
  it('HttpError becomes its JSON response', async () => {
    const app = new Router()
    app.get('/x', () => {
      throw new HttpError({ status: 403, code: 'forbidden', message: 'nope' })
    })
    const res = await app.fetch(req('/x'), {}, exec)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({
      ok: false,
      error: { code: 'forbidden', message: 'nope', retryable: false },
    })
  })

  it('unknown throw becomes opaque 500 and calls onError once', async () => {
    const onError = vi.fn()
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const app = new Router({ onError })
    app.get('/x', () => {
      throw new Error('secret detail')
    })
    const res = await app.fetch(req('/x'), {}, exec)
    expect(res.status).toBe(500)
    expect(res.headers.get('Retry-After')).toBe('5')
    const text = await res.text()
    expect(text).not.toContain('secret detail')
    expect(JSON.parse(text).error).toMatchObject({
      code: 'internal_error',
      retryable: true,
      retryAfterSec: 5,
    })
    expect(onError).toHaveBeenCalledTimes(1)
    spy.mockRestore()
  })

  it('handler throw and malformed path carry CORS when cors() is global; global throw does not', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const app = new Router()
    app.use(cors())
    app.get('/x', () => {
      throw new Error('boom')
    })
    app.get('/p/:id', ok)
    const a = await app.fetch(req('/x'), {}, exec)
    expect(a.status).toBe(500)
    expect(a.headers.get('Access-Control-Allow-Origin')).toBe('*')
    const b = await app.fetch(req('/p/%E0%A4%A'), {}, exec)
    expect(b.status).toBe(400)
    expect(b.headers.get('Access-Control-Allow-Origin')).toBe('*')

    const broken = new Router()
    broken.use(() => {
      throw new Error('mw broke')
    })
    const c = await broken.fetch(req('/x'), {}, exec)
    expect(c.status).toBe(500)
    expect(c.headers.get('X-Request-Id')).toBeTruthy()
    expect(c.headers.get('Access-Control-Allow-Origin')).toBeNull()
    spy.mockRestore()
  })

  it('101 is returned unchanged', async () => {
    const fake = { status: 101, headers: new Headers() } as unknown as Response
    const app = new Router()
    app.use(cors())
    app.get('/ws', () => fake)
    expect(await app.fetch(req('/ws'), {}, exec)).toBe(fake)
  })
})

describe('request id', () => {
  it('uses valid cf-ray, else UUID; ignores client id; overwrites handler id', async () => {
    const app = new Router()
    let seen = ''
    app.get('/x', (ctx) => {
      seen = getRequestId(ctx)
      return new Response('x', { headers: { 'X-Request-Id': 'handler-set' } })
    })
    app.post('/p', ok)
    const ray = '8f3a9b2c1d4e5f60-FRA'
    const a = await app.fetch(req('/x', { headers: { 'cf-ray': ray } }), {}, exec)
    expect(a.headers.get('X-Request-Id')).toBe(ray)
    expect(seen).toBe(ray)
    const b = await app.fetch(
      req('/x', { headers: { 'cf-ray': '<script>', 'X-Request-Id': 'client' } }),
      {},
      exec,
    )
    expect(b.headers.get('X-Request-Id')).toMatch(/^[0-9a-f-]{36}$/)
    for (const r of [
      await app.fetch(req('/nope'), {}, exec),
      await app.fetch(req('/p'), {}, exec),
      await app.fetch(req('/p', { method: 'OPTIONS' }), {}, exec),
    ]) {
      expect(r.headers.get('X-Request-Id')).toBeTruthy()
    }
  })
})
