import { env, SELF } from 'cloudflare:test'
import { importJWK, SignJWT } from 'jose'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveIngestSummary } from '@analytics/spec'
import { liveHandler } from '../src/routes/live'

const PROJECT = 'prj_test'
const OTHER = 'prj_other'
const ORIGIN = env.APP_ORIGIN
const URL_OK = `https://app.example.com/api/live?project=${PROJECT}`

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
async function until(fn: () => boolean, what: string) {
  for (let i = 0; i < 300; i++) {
    if (fn()) return
    await sleep(10)
  }
  throw new Error('timeout waiting for ' + what)
}

// --- auth helpers ------------------------------------------------------------------------

let privateKey: CryptoKey
let wrongKey: CryptoKey

async function token(sub: string, opts: { exp?: number; wrong?: boolean } = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  return (
    new SignJWT({ sid: 'sess_1', azp: ORIGIN, iss: 'https://clerk.test' })
      // cat: the session-token category real Clerk tokens carry; @clerk/backend 3 rejects JWTs without it.
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', cat: 'cl_B7d4PD111AAA' })
      .setSubject(sub)
      .setIssuedAt(now - 5)
      .setNotBefore(now - 5)
      .setExpirationTime(opts.exp ?? now + 60)
      .sign(opts.wrong ? wrongKey : privateKey)
  )
}

async function seed(id: string, members: Record<string, 'owner' | 'admin' | 'viewer'>) {
  await env.DB.prepare(
    'INSERT OR REPLACE INTO projects (id, name, hmac_secret, created_by, created_at) VALUES (?, ?, ?, ?, ?)',
  )
    .bind(id, id, '0'.repeat(64), Object.keys(members)[0] ?? 'user_x', 1)
    .run()
  await env.DB.prepare('DELETE FROM members WHERE project_id = ?').bind(id).run()
  for (const [u, r] of Object.entries(members)) {
    await env.DB.prepare(
      'INSERT INTO members (project_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
    )
      .bind(id, u, r, 1)
      .run()
  }
}

beforeAll(async () => {
  privateKey = (await importJWK(JSON.parse(env.TEST_PRIVATE_JWK), 'RS256')) as CryptoKey
  const { generateKeyPair } = await import('jose')
  wrongKey = (await generateKeyPair('RS256')).privateKey
  await seed(PROJECT, { user_owner: 'owner', user_viewer: 'viewer' })
  await seed('prj_ownerproj', { user_owner: 'owner' })
})

// --- socket helpers ----------------------------------------------------------------------

interface Sock {
  ws: WebSocket
  frames: Record<string, unknown>[]
  closed: { code: number; reason: string } | null
  waitFrames(n: number): Promise<Record<string, unknown>[]>
  waitClosed(): Promise<{ code: number; reason: string }>
}

function attach(res: Response): Sock {
  expect(res.status).toBe(101)
  const ws = res.webSocket!
  expect(ws).toBeTruthy()
  const s: Sock = {
    ws,
    frames: [],
    closed: null,
    waitFrames: async (n) => {
      await until(() => s.frames.length >= n, `${n} frames, have ${s.frames.length}`)
      return s.frames
    },
    waitClosed: async () => {
      await until(() => s.closed !== null, 'close')
      return s.closed!
    },
  }
  ws.addEventListener('message', (e) => s.frames.push(JSON.parse(e.data as string)))
  ws.addEventListener('close', (e) => (s.closed = { code: e.code, reason: e.reason }))
  ws.accept()
  return s
}

async function viaWorker(
  headers: Record<string, string> = {},
  url = URL_OK,
  sub: string | null = 'user_viewer',
): Promise<Response> {
  const h: Record<string, string> = { Upgrade: 'websocket', Origin: ORIGIN, ...headers }
  if (sub && !('Authorization' in h)) h.Authorization = `Bearer ${await token(sub)}`
  return SELF.fetch(url, { headers: h })
}

/** Calls the handler directly so bindings can be replaced by fakes. */
async function direct(
  headers: Record<string, string>,
  over: Record<string, unknown> = {},
  url = URL_OK,
): Promise<Response> {
  const request = new Request(url, { headers })
  return liveHandler({
    request,
    env: { ...env, ...over } as unknown as Env,
    exec: { waitUntil() {} },
    url: new URL(url),
    params: {},
    requestId: 'req_test',
    state: {},
  })
}

async function authedHeaders(sub = 'user_viewer', extra: Record<string, string> = {}) {
  return {
    Upgrade: 'websocket',
    Origin: ORIGIN,
    Authorization: `Bearer ${await token(sub)}`,
    ...extra,
  }
}

function fakeDo(handler: (req: Request) => Response | Promise<Response>) {
  const get = vi.fn(() => ({ fetch: (req: Request) => Promise.resolve(handler(req)) }))
  return { ns: { idFromName: (n: string) => n, get } as unknown as DurableObjectNamespace, get }
}

function jsonBody(status: number, error: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ ok: false, error }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface Spy {
  mock: { calls: unknown[][] }
}
let logSpy: Spy
let errSpy: Spy
beforeEach(() => {
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'debug').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

function liveLogs(): Record<string, unknown>[] {
  return [...logSpy.mock.calls, ...errSpy.mock.calls]
    .map((c) => c[0])
    .filter((s): s is string => typeof s === 'string' && s.startsWith('{'))
    .map((s) => JSON.parse(s) as Record<string, unknown>)
    .filter((l) => l.msg === 'live_upgrade')
}

async function expectSocketError(
  res: Response,
  code: string,
  closeCode: number,
  extra: Record<string, unknown> = {},
) {
  const s = attach(res)
  const closed = await s.waitClosed()
  expect(s.frames).toEqual([
    { v: 1, type: 'error', code, message: expect.any(String), close: true, ...extra },
  ])
  expect(closed).toEqual({ code: closeCode, reason: code })
  return s.frames[0]!
}

// --- tests -------------------------------------------------------------------------------

describe('success path', () => {
  it.each(['user_viewer', 'user_owner'])('%s gets 101, hello, and ticks', async (user) => {
    // own project per user: the DO pushes at most one tick per channel per second
    const project = user === 'user_owner' ? 'prj_ownerproj' : PROJECT
    const res = await viaWorker({}, `https://app.example.com/api/live?project=${project}`, user)
    const s = attach(res)
    const [hello] = await s.waitFrames(1)
    expect(hello).toMatchObject({ v: 1, type: 'hello', projectId: project })

    s.ws.send(JSON.stringify({ v: 1, type: 'subscribe', channels: ['all:1s'] }))
    await sleep(50) // let the DO apply the subscription

    const stub = env.LIVE_DO.get(env.LIVE_DO.idFromName(project))
    const now = Date.now()
    const summary: LiveIngestSummary = {
      projectId: project,
      receivedAt: now,
      day: new Date(now).toISOString().slice(0, 10),
      events: [
        {
          messageId: `m-${user}`,
          event: '$page',
          ts: now - 1000,
          country: 'US',
          weight: 1,
          who: 'anon:abcd1234',
        },
      ],
    }
    await stub.ingest(
      'sha256:' + user.length.toString(16).padStart(64, '0') + '',
      new Uint8Array([1]),
      summary,
    )
    await until(() => s.frames.some((f) => f.type === 'tick'), 'tick')
    expect(s.frames.find((f) => f.type === 'tick')).toMatchObject({ channel: 'all:1s' })
    s.ws.close(1000, 'bye')

    expect(liveLogs().at(-1)).toMatchObject({ outcome: 'ok', projectId: project })
  })

  it('forwards verified identity and strips credentials and client x-pulse headers', async () => {
    let seen: Request | undefined
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket]
    const { ns, get } = fakeDo((req) => {
      seen = req
      server.accept()
      return new Response(null, { status: 101, webSocket: client })
    })
    const res = await direct(
      await authedHeaders('user_viewer', {
        Cookie: '__session=abc; other=1',
        'X-Pulse-User-Id': 'user_evil',
        'x-pulse-project-id': 'prj_evil',
        'X-PULSE-Extra': 'nope',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        'Sec-WebSocket-Version': '13',
        Connection: 'Upgrade',
      }),
      { LIVE_DO: ns },
    )
    expect(res.status).toBe(101)
    expect(get).toHaveBeenCalledTimes(1)
    expect(seen!.method).toBe('GET')
    expect(seen!.headers.get('X-Pulse-User-Id')).toBe('user_viewer')
    expect(seen!.headers.get('X-Pulse-Project-Id')).toBe(PROJECT)
    expect(seen!.headers.get('Cookie')).toBeNull()
    expect(seen!.headers.get('Authorization')).toBeNull()
    expect([...seen!.headers.keys()].filter((k) => k.startsWith('x-pulse-')).sort()).toEqual([
      'x-pulse-project-id',
      'x-pulse-user-id',
    ])
    expect(seen!.headers.get('Upgrade')).toBe('websocket')
    expect(seen!.headers.get('Sec-WebSocket-Key')).toBe('dGhlIHNhbXBsZSBub25jZQ==')
    expect(seen!.headers.get('Sec-WebSocket-Version')).toBe('13')
  })
})

describe('plain HTTP failures', () => {
  it('426 without Upgrade', async () => {
    const res = await direct({ Origin: ORIGIN })
    expect(res.status).toBe(426)
    expect(res.headers.get('Upgrade')).toBe('websocket')
    expect(await res.json()).toMatchObject({ ok: false, error: { code: 'upgrade_required' } })
    expect(liveLogs()).toMatchObject([{ outcome: 'upgrade_required' }])
    expect(liveLogs()[0]).not.toHaveProperty('projectId', expect.anything())
  })

  it('accepts Upgrade case-insensitively', async () => {
    const res = await direct({ ...(await authedHeaders()), Upgrade: 'WebSocket' }, {}, URL_OK)
    expect(res.status).toBe(101)
    res.webSocket?.accept()
    res.webSocket?.close(1000)
  })

  it.each([
    ['/api/live', 'project query parameter is required'],
    ['/api/live?project=', 'project query parameter is required'],
    ['/api/live?project=nope', 'invalid project id'],
    ['/api/live?project=prj_bad-char', 'invalid project id'],
    [`/api/live?project=prj_${'a'.repeat(65)}`, 'invalid project id'],
  ])('400 for %s', async (path, message) => {
    const res = await direct(await authedHeaders(), {}, `https://app.example.com${path}`)
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: { code: 'bad_request', message } })
    expect(liveLogs()[0]).toMatchObject({ outcome: 'bad_request' })
    expect(liveLogs()[0]).not.toHaveProperty('projectId')
  })

  it.each([
    [undefined, 'missing'],
    ['https://evil.example', 'https://evil.example'],
    [`${ORIGIN}/`, `${ORIGIN}/`],
    [ORIGIN.toUpperCase(), ORIGIN.toUpperCase()],
  ])('403 for Origin %s, no socket', async (origin, shown) => {
    const headers: Record<string, string> = await authedHeaders()
    if (origin === undefined) delete headers.Origin
    else headers.Origin = origin
    const r = await SELF.fetch(URL_OK, { headers })
    expect(r.status).toBe(403)
    expect(r.webSocket).toBeNull()
    expect(await r.json()).toMatchObject({
      error: { code: 'origin_not_allowed', message: `origin ${shown} is not allowed` },
    })
  })
})

describe('failures inside the socket', () => {
  it('no credentials -> unauthorized / 4001', async () => {
    const res = await viaWorker({}, URL_OK, null)
    await expectSocketError(res, 'unauthorized', 4001)
  })

  it('expired and wrong-key tokens -> unauthorized / 4001', async () => {
    const expired = await token('user_viewer', { exp: Math.floor(Date.now() / 1000) - 120 })
    await expectSocketError(
      await viaWorker({ Authorization: `Bearer ${expired}` }),
      'unauthorized',
      4001,
    )
    const wrong = await token('user_viewer', { wrong: true })
    await expectSocketError(
      await viaWorker({ Authorization: `Bearer ${wrong}` }),
      'unauthorized',
      4001,
    )
  })

  it('non-member and unknown project -> forbidden / 4003, DO never called', async () => {
    const { ns, get } = fakeDo(() => new Response('should not be called', { status: 500 }))
    await expectSocketError(
      await direct(await authedHeaders('user_stranger'), { LIVE_DO: ns }),
      'forbidden',
      4003,
    )
    await expectSocketError(
      await direct(
        await authedHeaders('user_viewer'),
        { LIVE_DO: ns },
        'https://app.example.com/api/live?project=prj_missing',
      ),
      'forbidden',
      4003,
    )
    // member of another project only
    await seed(OTHER, { user_other: 'owner' })
    await expectSocketError(
      await direct(await authedHeaders('user_other'), { LIVE_DO: ns }),
      'forbidden',
      4003,
    )
    expect(get).not.toHaveBeenCalled()
    expect(liveLogs().map((l) => l.outcome)).toEqual(['forbidden', 'forbidden', 'forbidden'])
  })

  it('over the rate limit -> rate_limited retryAfterSec 60 / 4029, DO not called', async () => {
    const { ns, get } = fakeDo(() => new Response(null, { status: 500 }))
    const limit = vi.fn(async () => ({ success: false }))
    const res = await direct(await authedHeaders(), {
      LIVE_DO: ns,
      API_RATE_LIMITER: { limit },
    })
    await expectSocketError(res, 'rate_limited', 4029, { retryAfterSec: 60 })
    expect(limit).toHaveBeenCalledWith({ key: 'user:user_viewer' })
    expect(get).not.toHaveBeenCalled()
  })

  it('DO 429 too_many_connections -> retryAfterSec 5 / 4029 (and honours the DO value)', async () => {
    const a = fakeDo(() => jsonBody(429, { code: 'too_many_connections', retryable: true }))
    await expectSocketError(
      await direct(await authedHeaders(), { LIVE_DO: a.ns }),
      'too_many_connections',
      4029,
      { retryAfterSec: 5 },
    )
    const b = fakeDo(() =>
      jsonBody(429, { code: 'too_many_connections', retryable: true, retryAfterSec: 9 }),
    )
    await expectSocketError(
      await direct(await authedHeaders(), { LIVE_DO: b.ns }),
      'too_many_connections',
      4029,
      { retryAfterSec: 9 },
    )
    expect(liveLogs().map((l) => l.outcome)).toEqual([
      'too_many_connections',
      'too_many_connections',
    ])
  })

  it('DO project_mismatch -> project_mismatch / 1011, logged as error', async () => {
    const { ns } = fakeDo(() => jsonBody(400, { code: 'project_mismatch' }))
    const res = await direct(await authedHeaders(), { LIVE_DO: ns })
    const frame = await expectSocketError(res, 'project_mismatch', 1011)
    expect(frame).not.toHaveProperty('retryAfterSec')
    expect(
      errSpy.mock.calls.some((c) => String(c[0]).includes('"outcome":"project_mismatch"')),
    ).toBe(true)
  })

  it.each([
    ['non-JSON 500', () => new Response('boom', { status: 500 })],
    ['unknown code', () => jsonBody(400, { code: 'weird' })],
    ['no code', () => new Response('{}', { status: 400 })],
    [
      'stub.fetch throws',
      () => {
        throw new Error('do down')
      },
    ],
  ])('DO %s -> unavailable retryAfterSec 5 / 1013', async (_name, handler) => {
    const { ns } = fakeDo(handler)
    const res = await direct(await authedHeaders(), { LIVE_DO: ns })
    await expectSocketError(res, 'unavailable', 1013, { retryAfterSec: 5 })
    expect(liveLogs()).toMatchObject([{ outcome: 'unavailable' }])
  })

  it('LIVE_DO.get throwing -> unavailable', async () => {
    const ns = {
      idFromName: () => 'x',
      get: () => {
        throw new Error('no binding')
      },
    } as unknown as DurableObjectNamespace
    await expectSocketError(
      await direct(await authedHeaders(), { LIVE_DO: ns }),
      'unavailable',
      1013,
      { retryAfterSec: 5 },
    )
  })

  it('resolveRole throwing -> unavailable and outcome internal_error', async () => {
    const DB = {
      prepare: () => {
        throw new Error('d1 outage')
      },
    }
    const { ns, get } = fakeDo(() => new Response(null, { status: 500 }))
    const res = await direct(await authedHeaders(), { DB, LIVE_DO: ns })
    await expectSocketError(res, 'unavailable', 1013, { retryAfterSec: 5 })
    expect(get).not.toHaveBeenCalled()
    const logs = liveLogs()
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({ outcome: 'internal_error', projectId: PROJECT })
    expect(errSpy.mock.calls.length).toBeGreaterThan(0)
  })
})

describe('logging', () => {
  it('one live_upgrade line per attempt, with outcome and without user id or credentials', async () => {
    const headers = await authedHeaders('user_secret_id', { Cookie: '__session=cookie-value' })
    await direct(headers) // forbidden (not a member)
    const lines = liveLogs()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({
      msg: 'live_upgrade',
      service: 'query',
      outcome: 'forbidden',
      projectId: PROJECT,
      requestId: 'req_test',
    })
    expect(typeof lines[0]!.ms).toBe('number')
    const raw = JSON.stringify(lines)
    expect(raw).not.toContain('user_secret_id')
    expect(raw).not.toContain('cookie-value')
    expect(raw).not.toContain('Bearer')
  })
})
