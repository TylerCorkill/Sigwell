import { SELF } from 'cloudflare:test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { checkBatchResponse } from '@analytics/spec/validators'
import {
  PROJECT_ID,
  URL_BATCH,
  WRITE_KEY,
  basic,
  fakePipeline,
  gzip,
  insertKey,
  makeApp,
  makeEvent,
  post,
  resetDb,
} from './helpers'

const UNAUTHORIZED = {
  ok: false,
  error: { code: 'unauthorized', message: 'write key is invalid or revoked', retryable: false },
}
const EMPTY_KEY = 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

let logs: string[] = []

beforeEach(async () => {
  await resetDb()
  await insertKey({ id: 'key_01JTESTWRITE000000000000AA', key: WRITE_KEY, environment: 'staging' })
  logs = []
  vi.spyOn(console, 'log').mockImplementation((s: string) => void logs.push(String(s)))
  vi.spyOn(console, 'warn').mockImplementation((s: string) => void logs.push(String(s)))
  vi.spyOn(console, 'error').mockImplementation((s: string) => void logs.push(String(s)))
})

const events = (n: number) => Array.from({ length: n }, (_, i) => makeEvent(i))
const json = (o: unknown) => JSON.stringify(o)
const AUTH = { Authorization: basic(WRITE_KEY) }

async function expectError(res: Response, status: number) {
  expect(res.status).toBe(status)
  expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
  expect(res.headers.get('X-Request-Id')).toBeTruthy()
  const body = await res.json()
  expect(checkBatchResponse(body)).toBe(true)
  return body as { error: Record<string, unknown> }
}

describe('auth', () => {
  it('Basic header reaches the pipeline with the row data', async () => {
    const p = fakePipeline()
    const res = await makeApp(p.run)(post(json({ batch: events(3) }), AUTH))
    expect(res.status).toBe(200)
    expect(p.calls).toHaveLength(1)
    const c = p.calls[0]
    expect(c.key).toMatchObject({
      id: 'key_01JTESTWRITE000000000000AA',
      projectId: PROJECT_ID,
      environment: 'staging',
      kind: 'write',
      allowedOrigins: [],
    })
    expect(c.receivedAt).toBeInstanceOf(Date)
    expect(c.body.batch).toHaveLength(3)
    expect(c.origin).toBeNull()
  })

  it('accepts body.writeKey with text/plain, and strips it', async () => {
    const p = fakePipeline()
    const res = await makeApp(p.run)(
      post(json({ writeKey: WRITE_KEY, batch: events(1) }), { 'Content-Type': 'text/plain' }),
    )
    expect(res.status).toBe(200)
    expect('writeKey' in p.calls[0].body).toBe(false)
  })

  it('header wins over body key', async () => {
    const p = fakePipeline()
    const other = 'wk_live_OtherKeyAbcdefghij012345'
    await insertKey({ id: 'key_01JTESTOTHER000000000000AA', key: other })
    await makeApp(p.run)(post(json({ writeKey: other, batch: events(1) }), AUTH))
    expect(p.calls[0].key.id).toBe('key_01JTESTWRITE000000000000AA')
  })

  it('accepts lowercase scheme, missing padding and no trailing colon', async () => {
    const p = fakePipeline()
    const token = btoa(WRITE_KEY).replace(/=+$/, '')
    const res = await makeApp(p.run)(
      post(json({ batch: events(1) }), { Authorization: `  basic   ${token} ` }),
    )
    expect(res.status).toBe(200)
  })

  it('accepts a server key in the header', async () => {
    const p = fakePipeline()
    const sk = 'sk_live_ServerKeyAbcdefghij0123456'
    await insertKey({ id: 'key_01JTESTSERVER00000000000AA', key: sk, kind: 'server' })
    const res = await makeApp(p.run)(post(json({ batch: events(1) }), { Authorization: basic(sk) }))
    expect(res.status).toBe(200)
    expect(p.calls[0].key.kind).toBe('server')
  })

  const sk = 'sk_live_ServerKeyAbcdefghij0123456'
  const pat = 'wk_live_PatRowKeyAbcdefghij0123456'
  const cases: [string, () => Promise<Request>][] = [
    ['missing key', async () => post(json({ batch: events(1) }))],
    [
      'Bearer scheme',
      async () => post(json({ batch: events(1) }), { Authorization: `Bearer ${WRITE_KEY}` }),
    ],
    [
      'bad base64',
      async () => post(json({ batch: events(1) }), { Authorization: 'Basic !!!notbase64' }),
    ],
    ['empty key', async () => post(json({ batch: events(1) }), { Authorization: basic('', ':') })],
    [
      'bad format',
      async () => post(json({ batch: events(1) }), { Authorization: basic('wk_live_short') }),
    ],
    [
      'unknown key',
      async () =>
        post(json({ batch: events(1) }), {
          Authorization: basic('wk_live_UnknownKeyAbcdefghij01234'),
        }),
    ],
    ['sk_ key in body', async () => post(json({ writeKey: sk, batch: events(1) }))],
    [
      'pat row',
      async () => {
        await insertKey({ id: 'key_01JTESTPAT0000000000000AA', key: pat, kind: 'pat' })
        return post(json({ batch: events(1) }), { Authorization: basic(pat) })
      },
    ],
    [
      'revoked',
      async () => {
        const k = 'wk_live_RevokedKeyAbcdefghij01234'
        await insertKey({ id: 'key_01JTESTREVOKED00000000AA', key: k, revokedAt: 5 })
        return post(json({ batch: events(1) }), { Authorization: basic(k) })
      },
    ],
    [
      'expired',
      async () => {
        const k = 'wk_live_ExpiredKeyAbcdefghij01234'
        await insertKey({
          id: 'key_01JTESTEXPIRED00000000AA',
          key: k,
          expiresAt: Date.now() - 1000,
        })
        return post(json({ batch: events(1) }), { Authorization: basic(k) })
      },
    ],
    [
      'corrupt allowed_origins',
      async () => {
        const k = 'wk_live_CorruptKeyAbcdefghij01234'
        await insertKey({ id: 'key_01JTESTCORRUPT00000000AA', key: k, allowedOrigins: '{"a":1}' })
        return post(json({ batch: events(1) }), { Authorization: basic(k) })
      },
    ],
  ]
  it.each(cases)('401 for %s', async (_name, build) => {
    const p = fakePipeline()
    const res = await makeApp(p.run)(await build())
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual(UNAUTHORIZED)
    expect(p.calls).toHaveLength(0)
  })

  it('401 bodies validate against the response schema', async () => {
    const res = await makeApp(fakePipeline().run)(post(json({ batch: events(1) })))
    await expectError(res, 401)
  })
})

describe('origin allow-list', () => {
  const key = 'wk_live_OriginKeyAbcdefghij012345'
  beforeEach(() =>
    insertKey({
      id: 'key_01JTESTORIGIN00000000000AA',
      key,
      allowedOrigins: '["https://acme.example"]',
    }),
  )
  const req = (origin?: string) =>
    post(json({ batch: events(1) }), {
      Authorization: basic(key),
      ...(origin ? { Origin: origin } : {}),
    })

  it('passes with matching origin and with no origin', async () => {
    const p = fakePipeline()
    expect((await makeApp(p.run)(req('https://acme.example'))).status).toBe(200)
    expect((await makeApp(p.run)(req())).status).toBe(200)
    expect(p.calls[0].origin).toBe('https://acme.example')
  })

  it('403 for another origin and for "null"', async () => {
    for (const o of ['https://evil.example', 'null', 'https://acme.example/']) {
      const body = await expectError(await makeApp(fakePipeline().run)(req(o)), 403)
      expect(body.error).toMatchObject({ code: 'origin_not_allowed', retryable: false })
    }
  })
})

describe('body handling', () => {
  it.each([
    ['not json', 'nope'],
    ['empty body', ''],
    ['object without batch', '{"foo":1}'],
    ['array', '[]'],
    ['batch string', '{"batch":"x"}'],
    ['null', 'null'],
  ])('400 for %s', async (_n, text) => {
    const body = await expectError(await makeApp(fakePipeline().run)(post(text, AUTH)), 400)
    expect(body.error).toMatchObject({ code: 'malformed_body', retryable: false })
  })

  it('400 for invalid UTF-8', async () => {
    const res = await makeApp(fakePipeline().run)(post(new Uint8Array([0x7b, 0xff, 0x7d]), AUTH))
    await expectError(res, 400)
  })

  it('413 on Content-Length without reading the body', async () => {
    const res = await makeApp(fakePipeline().run)(
      post(json({ batch: [] }), { ...AUTH, 'Content-Length': '2000000' }),
    )
    const body = await expectError(res, 413)
    expect(body.error).toMatchObject({
      code: 'batch_too_large',
      retryable: true,
      split: true,
      message: 'body is 2000000 bytes; limit is 1048576 bytes',
    })
  })

  it('ignores a non-numeric Content-Length', async () => {
    const p = fakePipeline()
    const res = await makeApp(p.run)(
      post(json({ batch: events(1) }), { ...AUTH, 'Content-Length': '-5' }),
    )
    expect(res.status).toBe(200)
  })

  it('413 for a 1.2 MB body streamed without Content-Length', async () => {
    const big = new Uint8Array(1_200_000).fill(0x20)
    const stream = new ReadableStream({
      start(c) {
        for (let i = 0; i < big.length; i += 65536) c.enqueue(big.subarray(i, i + 65536))
        c.close()
      },
    })
    const req = new Request(URL_BATCH, {
      method: 'POST',
      body: stream,
      headers: AUTH,
      duplex: 'half',
    } as RequestInit)
    const body = await expectError(await makeApp(fakePipeline().run)(req), 413)
    expect(body.error).toMatchObject({ message: 'body exceeds 1048576 bytes', split: true })
  })

  it('gzip body parses like the plain body', async () => {
    const p = fakePipeline()
    const gz = await gzip(json({ batch: events(3) }))
    const res = await makeApp(p.run)(post(gz, { ...AUTH, 'Content-Encoding': 'gzip' }))
    expect(res.status).toBe(200)
    expect(p.calls[0].body.batch).toHaveLength(3)
  })

  it('gzip header without gzip magic bytes is used as-is', async () => {
    const p = fakePipeline()
    const res = await makeApp(p.run)(
      post(json({ batch: events(2) }), { ...AUTH, 'Content-Encoding': 'gzip' }),
    )
    expect(res.status).toBe(200)
    expect(p.calls[0].body.batch).toHaveLength(2)
  })

  it('413 for a small gzip body that decodes past 1 MiB', async () => {
    const gz = await gzip(' '.repeat(1_200_000))
    expect(gz.length).toBeLessThan(60_000)
    const body = await expectError(
      await makeApp(fakePipeline().run)(post(gz, { ...AUTH, 'Content-Encoding': 'gzip' })),
      413,
    )
    expect(body.error.message).toBe('decoded body exceeds 1048576 bytes')
  })

  it('400 for a corrupt gzip stream', async () => {
    const gz = await gzip(json({ batch: events(3) }))
    const res = await makeApp(fakePipeline().run)(
      post(gz.subarray(0, gz.length - 12), { ...AUTH, 'Content-Encoding': 'gzip' }),
    )
    await expectError(res, 400)
  })

  it('400 for Content-Encoding br', async () => {
    const body = await expectError(
      await makeApp(fakePipeline().run)(
        post(json({ batch: events(1) }), { ...AUTH, 'Content-Encoding': 'br' }),
      ),
      400,
    )
    expect(body.error.message).toBe('unsupported content-encoding br')
  })
})

describe('event limits', () => {
  it('101 events is 413, 100 reaches the pipeline', async () => {
    const p = fakePipeline()
    const body = await expectError(
      await makeApp(p.run)(post(json({ batch: events(101) }), AUTH)),
      413,
    )
    expect(body.error).toMatchObject({
      message: 'batch has 101 events; limit is 100',
      retryable: true,
      split: true,
    })
    expect(p.calls).toHaveLength(0)
    expect((await makeApp(p.run)(post(json({ batch: events(100) }), AUTH))).status).toBe(200)
    expect(p.calls).toHaveLength(1)
  })

  it('empty batch acks without calling the pipeline', async () => {
    const p = fakePipeline()
    const res = await makeApp(p.run)(post(json({ batch: [] }), AUTH))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toEqual({
      ok: true,
      batchKey: EMPTY_KEY,
      duplicate: false,
      accepted: 0,
      rejected: [],
    })
    expect(checkBatchResponse(body)).toBe(true)
    expect(p.calls).toHaveLength(0)
  })

  it('an empty batch still needs a valid key', async () => {
    expect((await makeApp(fakePipeline().run)(post(json({ batch: [] })))).status).toBe(401)
  })

  it('records oversized events instead of rejecting the batch', async () => {
    const p = fakePipeline()
    const big = makeEvent(2, { properties: { blob: 'x'.repeat(40_000) } })
    const batch = [makeEvent(0), null, big, 'str', 5]
    const res = await makeApp(p.run)(post(json({ batch }), AUTH))
    expect(res.status).toBe(200)
    const { oversized } = p.calls[0]
    expect([...oversized.keys()]).toEqual([2])
    expect(oversized.get(2)).toBe(new TextEncoder().encode(JSON.stringify(big)).length)
  })

  it('passes sentAt, context and attempt through unvalidated', async () => {
    const p = fakePipeline()
    await makeApp(p.run)(
      post(json({ batch: events(1), sentAt: 5, context: 'x', attempt: {} }), AUTH),
    )
    expect(p.calls[0].body).toMatchObject({ sentAt: 5, context: 'x', attempt: {} })
  })
})

describe('availability', () => {
  it('503 with Retry-After when D1 fails', async () => {
    const app = makeApp(fakePipeline().run)
    const { env } = await import('cloudflare:workers')
    const spy = vi.spyOn(env.DB, 'prepare').mockImplementation(() => {
      throw new Error('D1 down')
    })
    const res = await app(post(json({ batch: events(1) }), AUTH))
    spy.mockRestore()
    const body = await expectError(res, 503)
    expect(body.error).toMatchObject({ code: 'unavailable', retryable: true, retryAfterSec: 5 })
    expect(res.headers.get('Retry-After')).toBe('5')
  })
})

describe('routes', () => {
  it('OPTIONS preflight', async () => {
    for (const path of ['/v1/batch', '/anything']) {
      const res = await makeApp(fakePipeline().run)(
        new Request(`https://ingest.example.com${path}`, {
          method: 'OPTIONS',
          headers: { Origin: 'https://x.example', 'Access-Control-Request-Method': 'POST' },
        }),
      )
      expect(res.status).toBe(204)
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
      expect(res.headers.get('Access-Control-Allow-Methods')).toBe('POST, OPTIONS')
      expect(res.headers.get('Access-Control-Allow-Headers')).toBe(
        'Authorization, Content-Type, Content-Encoding',
      )
      expect(res.headers.get('Access-Control-Max-Age')).toBe('86400')
    }
  })

  it('405 for GET /v1/batch, 404 for unknown path', async () => {
    const app = makeApp(fakePipeline().run)
    const r405 = await app(new Request(URL_BATCH))
    const b405 = await expectError(r405, 405)
    expect(b405.error).toEqual({
      code: 'method_not_allowed',
      message: 'use POST',
      retryable: false,
    })
    expect(r405.headers.get('Allow')).toBe('POST, OPTIONS')
    const r404 = await app(post('{}', {}, 'https://ingest.example.com/nope'))
    const b404 = await expectError(r404, 404)
    expect(b404.error).toEqual({ code: 'not_found', message: 'no route', retryable: false })
  })

  it('healthz stays up with CORS headers and exposes headers', async () => {
    const res = await makeApp(fakePipeline().run)(new Request('https://ingest.example.com/healthz'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Expose-Headers')).toBe('Retry-After, X-Request-Id')
    expect(res.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
  })

  it('the default pipeline never acks without the DO (no LIVE_DO in the test config)', async () => {
    const res = await SELF.fetch(URL_BATCH, {
      method: 'POST',
      body: json({ batch: events(1) }),
      headers: AUTH,
    })
    const body = await expectError(res, 503)
    expect(body.error).toMatchObject({ message: 'durable write failed; retry', retryAfterSec: 5 })
    expect(res.headers.get('Retry-After')).toBe('5')
  })
})

describe('logging', () => {
  it('never logs the key or Authorization value', async () => {
    const p = fakePipeline()
    await makeApp(p.run)(post(json({ batch: events(2) }), AUTH))
    await makeApp(p.run)(post(json({ writeKey: WRITE_KEY, batch: events(2) })))
    await makeApp(p.run)(
      post(json({ batch: events(2) }), {
        Authorization: basic('wk_live_UnknownKeyAbcdefghij01234'),
      }),
    )
    expect(logs.length).toBeGreaterThanOrEqual(3)
    const all = logs.join('\n')
    expect(all).not.toContain(WRITE_KEY)
    expect(all).not.toContain(btoa(WRITE_KEY + ':'))
    expect(all).not.toContain('Basic ')
    const first = JSON.parse(logs[0])
    expect(first).toMatchObject({ status: 200, projectId: PROJECT_ID, events: 2 })
    expect(first.bytes).toBeGreaterThan(0)
  })
})
