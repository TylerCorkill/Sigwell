import { env } from 'cloudflare:workers'
import { runInDurableObject } from 'cloudflare:test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveIngestEvent, LiveIngestSummary } from '@analytics/spec'
import { LiveDO } from '../src/live/live-do'
import late from '../../../packages/spec/examples/stored/06-late-mobile-screen.json'

const RECEIVED = 1796742190000 // 2026-12-08T15:03:10.000Z
const PROJECT = 'prj_01JEXW3K8P5Q2R7T9V4M6N8B1C'
let n = 0

const keyOf = (i: number) => 'sha256:' + i.toString(16).padStart(64, '0')
const newStub = () => env.LIVE_DO.get(env.LIVE_DO.idFromName(`t15-${++n}-${Math.random()}`))

function ev(over: Partial<LiveIngestEvent> = {}): LiveIngestEvent {
  return {
    messageId: `m${++n}`,
    event: '$page',
    ts: RECEIVED - 5000,
    country: 'US',
    weight: 1,
    who: 'anon:abcd1234',
    ...over,
  }
}

function summary(events: LiveIngestEvent[], over: Partial<LiveIngestSummary> = {}) {
  return { projectId: PROJECT, receivedAt: RECEIVED, day: '2026-12-08', events, ...over }
}

const GZ = new Uint8Array([1, 2, 3])
let keyN = 0
const ingest = (stub: DurableObjectStub<LiveDO>, events: LiveIngestEvent[], over = {}) =>
  stub.ingest(keyOf(++keyN), GZ, summary(events, over))

interface Client {
  ws: WebSocket
  frames: Record<string, unknown>[]
  closed: { code: number; reason: string } | null
  send(o: unknown): void
  waitFrames(count: number): Promise<Record<string, unknown>[]>
  waitClosed(): Promise<{ code: number; reason: string }>
  quiet(ms?: number): Promise<void>
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
async function until(fn: () => boolean, what: string) {
  for (let i = 0; i < 200; i++) {
    if (fn()) return
    await sleep(10)
  }
  throw new Error('timeout waiting for ' + what)
}

const headers = (user = 'user_a', project = PROJECT) => ({
  Upgrade: 'websocket',
  'X-Pulse-User-Id': user,
  'X-Pulse-Project-Id': project,
})

async function connect(stub: DurableObjectStub<LiveDO>, user = 'user_a'): Promise<Client> {
  const res = await stub.fetch('https://live/connect', { headers: headers(user) })
  expect(res.status).toBe(101)
  const ws = res.webSocket!
  ws.accept()
  const c: Client = {
    ws,
    frames: [],
    closed: null,
    send: (o) => ws.send(typeof o === 'string' ? o : JSON.stringify(o)),
    waitFrames: async (count) => {
      await until(() => c.frames.length >= count, `${count} frames, have ${c.frames.length}`)
      return c.frames
    },
    waitClosed: async () => {
      await until(() => c.closed !== null, 'close')
      return c.closed!
    },
    quiet: (ms = 60) => sleep(ms),
  }
  ws.addEventListener('message', (e) => {
    c.frames.push(JSON.parse(e.data as string))
  })
  ws.addEventListener('close', (e) => {
    c.closed = { code: e.code, reason: e.reason }
  })
  await c.waitFrames(1) // hello
  return c
}

function attachments(stub: DurableObjectStub<LiveDO>) {
  return runInDurableObject(stub, (_i, state) =>
    state.getWebSockets().map((w) => w.deserializeAttachment() as Record<string, unknown>),
  )
}

async function subscribe(stub: DurableObjectStub<LiveDO>, c: Client, channels: string[]) {
  c.send({ v: 1, type: 'subscribe', channels })
  await until(() => c.frames.length >= 0, '')
  for (let i = 0; i < 200; i++) {
    const a = await attachments(stub)
    if (channels.every((ch) => a.some((x) => (x.channels as string[]).includes(ch)))) return
    await sleep(10)
  }
  throw new Error('subscribe not applied')
}

let logSpy: { mock: { calls: unknown[][] } }
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(RECEIVED)
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  // T16: a faked 2026 clock would put the first-ingest archive alarm in the runtime's past.
  vi.spyOn(
    LiveDO.prototype as unknown as { ensureArchiveAlarm(): Promise<void> },
    'ensureArchiveAlarm',
  ).mockResolvedValue()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const logs = (): Record<string, unknown>[] =>
  logSpy.mock.calls
    .map((c) => c[0])
    .filter((s): s is string => typeof s === 'string' && s.startsWith('{'))
    .map((s) => JSON.parse(s) as Record<string, unknown>)

describe('connect', () => {
  it('101, hello with backfill from live_10s, hibernatable attachment', async () => {
    const stub = newStub()
    // 3 buckets: current, 5 min ago, and 20 min ago (outside the window, ignored by the SQL cutoff)
    await ingest(stub, [
      ev({ ts: RECEIVED - 5000, weight: 2 }),
      ev({ ts: RECEIVED - 5000, event: 'b' }),
      ev({ ts: RECEIVED - 300_000 }),
    ])
    const c = await connect(stub)
    expect(c.frames[0]).toEqual({
      v: 1,
      type: 'hello',
      projectId: PROJECT,
      serverTime: new Date(RECEIVED).toISOString(),
      backfill: {
        channel: 'all:10s',
        buckets: [
          [Math.floor((RECEIVED - 300_000) / 10_000) * 10, 1],
          [Math.floor((RECEIVED - 5000) / 10_000) * 10, 3],
        ],
      },
    })
    expect(await attachments(stub)).toEqual([
      { userId: 'user_a', connectedAt: RECEIVED, channels: [] },
    ])
    expect(logs()).toContainEqual({ msg: 'live_ws_open', projectId: PROJECT, sockets: 1 })
  })

  it('hello backfill cutoff excludes buckets older than 15 min', async () => {
    const stub = newStub()
    await ingest(stub, [ev({ ts: RECEIVED - 5000 })])
    vi.setSystemTime(RECEIVED + 14 * 60_000)
    expect((await connect(stub)).frames[0]).toMatchObject({
      backfill: { buckets: [[expect.any(Number), 1]] },
    })
    vi.setSystemTime(RECEIVED + 16 * 60_000)
    expect((await connect(stub)).frames[0]).toMatchObject({ backfill: { buckets: [] } })
  })

  it('error responses', async () => {
    const stub = newStub()
    const j = async (r: Response) => ({ status: r.status, body: await r.json() })
    const shape = (code: string, retryable = false, extra = {}) => ({
      ok: false,
      error: { code, message: expect.any(String), retryable, ...extra },
    })
    let r = await j(
      await stub.fetch('https://live/connect', { headers: { 'X-Pulse-User-Id': 'u' } }),
    )
    expect(r).toEqual({ status: 426, body: shape('upgrade_required') })
    r = await j(await stub.fetch('https://live/connect', { headers: { Upgrade: 'WebSocket' } }))
    expect(r).toEqual({ status: 400, body: shape('bad_request') })
    r = await j(
      await stub.fetch('https://live/connect', {
        headers: { Upgrade: 'websocket', 'X-Pulse-User-Id': 'u' },
      }),
    )
    expect(r.status).toBe(400)
    await connect(stub) // binds project via header
    expect(
      await runInDurableObject(stub, (_i, s) =>
        s.storage.sql.exec(`SELECT value FROM meta WHERE key='project_id'`).toArray(),
      ),
    ).toEqual([{ value: PROJECT }])
    r = await j(
      await stub.fetch('https://live/connect', { headers: headers('user_a', 'prj_other') }),
    )
    expect(r).toEqual({ status: 400, body: shape('project_mismatch') })
  })

  it('11th socket for the same user gets 429', async () => {
    const stub = newStub()
    for (let i = 0; i < 10; i++) await connect(stub, 'user_a')
    const res = await stub.fetch('https://live/connect', { headers: headers('user_a') })
    expect(res.status).toBe(429)
    expect(await res.json()).toEqual({
      ok: false,
      error: {
        code: 'too_many_connections',
        message: expect.any(String),
        retryable: true,
        retryAfterSec: 5,
      },
    })
    expect((await stub.fetch('https://live/connect', { headers: headers('user_b') })).status).toBe(
      101,
    )
  })

  it('existing project binding from ingest is respected', async () => {
    const stub = newStub()
    await ingest(stub, [ev()])
    const res = await stub.fetch('https://live/connect', { headers: headers('u', 'prj_other') })
    expect(res.status).toBe(400)
  })
})

describe('client frames', () => {
  it('subscribe / unsubscribe update the attachment; no ack', async () => {
    const stub = newStub()
    const c = await connect(stub)
    await subscribe(stub, c, ['all:1s', 'all:1s', 'stream'])
    expect((await attachments(stub))[0]!.channels).toEqual(['all:1s', 'stream'])
    c.send({ v: 1, type: 'unsubscribe', channels: ['stream', 'event:nope:1s'] })
    for (let i = 0; i < 100; i++) {
      if (((await attachments(stub))[0]!.channels as string[]).length === 1) break
      await sleep(10)
    }
    expect((await attachments(stub))[0]!.channels).toEqual(['all:1s'])
    await c.quiet()
    expect(c.frames).toHaveLength(1)
  })

  it('invalid channel, too many channels, bad shapes -> non-closing bad_request, nothing applied', async () => {
    const stub = newStub()
    const c = await connect(stub)
    const err = (message: string) => ({
      v: 1,
      type: 'error',
      code: 'bad_request',
      message,
      close: false,
    })
    c.send({ v: 1, type: 'subscribe', channels: ['all:1s', 'event:a:b:1s'] })
    await c.waitFrames(2)
    expect(c.frames[1]).toEqual(err('invalid channel event:a:b:1s'))
    c.send({ v: 1, type: 'subscribe', channels: ['foo'] })
    await c.waitFrames(3)
    expect(c.frames[2]).toEqual(err('invalid channel foo'))
    c.send({
      v: 1,
      type: 'subscribe',
      channels: Array.from({ length: 51 }, (_, i) => `event:e${i}:1s`),
    })
    await c.waitFrames(4)
    expect(c.frames[3]).toEqual(err('too many channels'))
    for (const bad of [
      { v: 1, type: 'subscribe' },
      { v: 1, type: 'subscribe', channels: [] },
      { v: 1, type: 'subscribe', channels: 'all:1s' },
      { v: 1, type: 'subscribe', channels: [1] },
      { v: 1, type: 'unsubscribe' },
    ]) {
      c.send(bad)
    }
    await c.waitFrames(9)
    for (const f of c.frames.slice(4)) {
      expect(f).toEqual(err('channels must be a non-empty array of strings'))
    }
    expect((await attachments(stub))[0]!.channels).toEqual([])
  })

  it('binary, oversize, non-JSON, non-object, v:2, unknown type, ping', async () => {
    const stub = newStub()
    const c = await connect(stub)
    c.ws.send(new Uint8Array([1, 2]).buffer)
    c.ws.send('x'.repeat(5000))
    c.ws.send('not json')
    c.ws.send('[1,2]')
    c.send({ v: 2, type: 'ping' })
    c.send({ v: 1, type: 'brand_new' })
    c.ws.send('{"v":1,"type":"ping"}')
    await c.waitFrames(7)
    await c.quiet()
    // the auto-response answers without waking the DO, so the pong overtakes the error frames
    expect(c.frames[1]).toEqual({ v: 1, type: 'pong' })
    expect(c.frames.slice(2)).toEqual([
      {
        v: 1,
        type: 'error',
        code: 'bad_request',
        message: 'binary frames not supported',
        close: false,
      },
      { v: 1, type: 'error', code: 'bad_request', message: 'invalid frame', close: false },
      { v: 1, type: 'error', code: 'bad_request', message: 'invalid frame', close: false },
      { v: 1, type: 'error', code: 'bad_request', message: 'invalid frame', close: false },
      {
        v: 1,
        type: 'error',
        code: 'unsupported_version',
        message: 'protocol version not supported',
        close: false,
      },
    ])
  })
})

describe('push', () => {
  it('all:1s tick arrives within the ingest call; duplicate batch pushes nothing', async () => {
    const stub = newStub()
    const c = await connect(stub)
    await subscribe(stub, c, ['all:1s'])
    const e1 = ev({ ts: RECEIVED - 5000, weight: 2.5 })
    const events = [e1, ev({ ts: RECEIVED - 5000, event: 'signed_up' })]
    const key = keyOf(9000)
    await stub.ingest(key, GZ, summary(events))
    await c.waitFrames(2)
    expect(c.frames[1]).toEqual({
      v: 1,
      type: 'tick',
      channel: 'all:1s',
      t: (RECEIVED - 5000) / 1000,
      counts: { $page: 2.5, signed_up: 1 },
    })
    vi.setSystemTime(RECEIVED + 5000)
    expect(await stub.ingest(key, GZ, summary(events))).toEqual({ ok: true, isNew: false })
    await c.quiet()
    expect(c.frames).toHaveLength(2)
    expect(logs().find((l) => l.msg === 'live_push')).toMatchObject({
      projectId: PROJECT,
      sockets: 1,
      frames: 1,
      sends: 1,
    })
  })

  it('event:<name> channel only gets its own event; no frame without it', async () => {
    const stub = newStub()
    const c = await connect(stub)
    await subscribe(stub, c, ['event:signed_up:1s'])
    await ingest(stub, [ev(), ev({ event: 'signed_up', weight: 3 })])
    await c.waitFrames(2)
    expect(c.frames[1]).toMatchObject({ channel: 'event:signed_up:1s', counts: { signed_up: 3 } })
    vi.setSystemTime(RECEIVED + 2000)
    await ingest(stub, [ev()])
    await c.quiet()
    expect(c.frames).toHaveLength(2)
  })

  it('all:10s uses 10 s bucket starts and events up to 15 min old; 1s skips events > 120 s old', async () => {
    const stub = newStub()
    const c = await connect(stub)
    await subscribe(stub, c, ['all:10s', 'all:1s'])
    await ingest(stub, [ev({ ts: RECEIVED - 600_000 })])
    await c.waitFrames(2)
    await c.quiet()
    expect(c.frames.slice(1)).toEqual([
      {
        v: 1,
        type: 'tick',
        channel: 'all:10s',
        t: Math.floor((RECEIVED - 600_000) / 10_000) * 10,
        counts: { $page: 1 },
      },
    ])
  })

  it('throttle: 200 ms apart holds, 1 s after the first flush sends held + new', async () => {
    const stub = newStub()
    const c = await connect(stub)
    await subscribe(stub, c, ['all:1s'])
    await ingest(stub, [ev({ ts: RECEIVED - 5000 })]) // flush #1 at T
    await c.waitFrames(2)
    vi.setSystemTime(RECEIVED + 200)
    await ingest(stub, [ev({ ts: RECEIVED - 4000 })]) // held
    vi.setSystemTime(RECEIVED + 999)
    await ingest(stub, [ev({ ts: RECEIVED - 4000, weight: 2 })]) // still held
    await c.quiet()
    expect(c.frames).toHaveLength(2)
    vi.setSystemTime(RECEIVED + 1000)
    await ingest(stub, [ev({ ts: RECEIVED - 3000 })])
    await c.waitFrames(4)
    expect(c.frames.slice(2)).toEqual([
      { v: 1, type: 'tick', channel: 'all:1s', t: (RECEIVED - 4000) / 1000, counts: { $page: 3 } },
      { v: 1, type: 'tick', channel: 'all:1s', t: (RECEIVED - 3000) / 1000, counts: { $page: 1 } },
    ])
  })

  it('lastFlush untouched by an ingest that sent nothing; pending dropped after unsubscribe', async () => {
    const stub = newStub()
    const c = await connect(stub)
    await subscribe(stub, c, ['event:x:1s', 'all:1s'])
    await ingest(stub, [ev()]) // x absent: only all:1s flushes
    await c.waitFrames(2)
    const st = () =>
      runInDurableObject(stub, (i) => {
        const p = (i as LiveDO).wsPush
        return { pending: [...p.pending.keys()], flushed: [...p.lastFlush.keys()] }
      })
    expect(await st()).toEqual({ pending: [], flushed: ['all:1s'] })
    // hold some pending data on all:1s, then unsubscribe
    vi.setSystemTime(RECEIVED + 100)
    await ingest(stub, [ev()])
    expect((await st()).pending).toEqual(['all:1s'])
    c.send({ v: 1, type: 'unsubscribe', channels: ['all:1s'] })
    for (let i = 0; i < 100; i++) {
      if (((await attachments(stub))[0]!.channels as string[]).length === 1) break
      await sleep(10)
    }
    vi.setSystemTime(RECEIVED + 200)
    await ingest(stub, [ev({ event: 'x' })])
    await c.waitFrames(3)
    expect(await st()).toEqual({ pending: [], flushed: ['event:x:1s'] })
  })

  it('stream: LiveEvents, cap of 100 with dropped', async () => {
    const stub = newStub()
    const c = await connect(stub)
    await subscribe(stub, c, ['stream'])
    const events = Array.from({ length: 150 }, (_, i) =>
      ev({
        messageId: `s${i}`,
        ts: i === 0 ? RECEIVED - 3_600_000 : RECEIVED - 1000,
        os: i === 1 ? 'iOS' : undefined,
      }),
    )
    await ingest(stub, events)
    await c.waitFrames(2)
    const f = c.frames[1] as { events: Record<string, unknown>[]; dropped: number; channel: string }
    expect(f.channel).toBe('stream')
    expect(f.events).toHaveLength(100)
    expect(f.dropped).toBe(50)
    expect(f.events[0]).toEqual({
      messageId: 's0',
      event: '$page',
      timestamp: new Date(RECEIVED - 3_600_000).toISOString(),
      receivedAt: new Date(RECEIVED).toISOString(),
      who: 'anon:abcd1234',
      country: 'US',
    })
    expect(f.events[1]!.os).toBe('iOS')
  })

  it('late event: rollup_delta to every socket, subscribed or not', async () => {
    const stub = newStub()
    const a = await connect(stub, 'user_a')
    const b = await connect(stub, 'user_b')
    await subscribe(stub, b, ['all:1s'])
    vi.setSystemTime(Date.parse(late.receivedAt))
    await ingest(
      stub,
      [
        ev({
          messageId: late.messageId,
          event: late.event,
          ts: Date.parse(late.timestamp),
          country: 'DE',
        }),
      ],
      { receivedAt: Date.parse(late.receivedAt) },
    )
    const delta = { v: 1, type: 'rollup_delta', day: '2026-12-05', counts: { $screen: 1 } }
    await a.waitFrames(2)
    await b.waitFrames(2)
    await a.quiet()
    expect(a.frames[1]).toEqual(delta)
    expect(b.frames.slice(1)).toEqual([delta])
  })

  it('no sockets: onIngested builds nothing', async () => {
    const stub = newStub()
    await ingest(stub, [ev()])
    const st = await runInDurableObject(stub, (i) => (i as LiveDO).wsPush.pending.size)
    expect(st).toBe(0)
    expect(logs().some((l) => l.msg === 'live_push')).toBe(false)
  })
})

describe('closing', () => {
  it('socket older than 1 h: session_expired + 4000 at the next push, nothing else', async () => {
    const stub = newStub()
    const c = await connect(stub)
    vi.setSystemTime(RECEIVED + 3_600_001)
    await ingest(stub, [ev({ ts: RECEIVED - 5000 })], {
      receivedAt: RECEIVED + 3_600_001,
    })
    expect(await c.waitClosed()).toEqual({ code: 4000, reason: 'session_expired' })
    expect(c.frames.slice(1)).toEqual([
      {
        v: 1,
        type: 'error',
        code: 'session_expired',
        message: 'reconnect with a fresh session',
        close: true,
      },
    ])
  })

  it('expired socket is also closed on its next client message', async () => {
    const stub = newStub()
    const c = await connect(stub)
    vi.setSystemTime(RECEIVED + 3_600_001)
    c.send({ v: 1, type: 'subscribe', channels: ['all:1s'] })
    expect(await c.waitClosed()).toEqual({ code: 4000, reason: 'session_expired' })
    expect(c.frames[1]).toMatchObject({ code: 'session_expired', close: true })
  })

  it('revoke closes only that user, is idempotent', async () => {
    const stub = newStub()
    const x1 = await connect(stub, 'user_x')
    const x2 = await connect(stub, 'user_x')
    const y = await connect(stub, 'user_y')
    expect(await stub.revoke('user_x')).toEqual({ closed: 2 })
    for (const c of [x1, x2]) {
      expect(await c.waitClosed()).toEqual({ code: 4003, reason: 'revoked' })
      expect(c.frames[1]).toEqual({
        v: 1,
        type: 'error',
        code: 'revoked',
        message: 'access revoked',
        close: true,
      })
    }
    expect(y.closed).toBeNull()
    expect(await stub.revoke('user_x')).toEqual({ closed: 0 })
    expect(await stub.revoke('nobody')).toEqual({ closed: 0 })
  })

  it('webSocketMessage exception closes only that socket with 1011', async () => {
    const stub = newStub()
    const a = await connect(stub, 'user_a')
    const b = await connect(stub, 'user_b')
    await runInDurableObject(stub, (_i, state) => {
      const [first] = state.getWebSockets('user:user_a')
      vi.spyOn(first!, 'deserializeAttachment').mockImplementation(() => {
        throw new Error('boom')
      })
    })
    a.send({ v: 1, type: 'subscribe', channels: ['all:1s'] })
    expect(await a.waitClosed()).toEqual({ code: 1011, reason: 'internal' })
    expect(a.frames[1]).toMatchObject({ code: 'internal', close: true })
    expect(b.closed).toBeNull()
  })

  it('client close completes the handshake and logs', async () => {
    const stub = newStub()
    const c = await connect(stub)
    c.ws.close(1000, 'bye')
    await c.waitClosed()
    // Close logs are async: the previous test's 1011 close can land here first, so wait for ours.
    const ours = (l: { msg?: unknown; code?: unknown }) =>
      l.msg === 'live_ws_close' && l.code === 1000
    await until(() => logs().some(ours), 'close log')
    expect(logs().find(ours)).toEqual({
      msg: 'live_ws_close',
      projectId: PROJECT,
      code: 1000,
    })
  })
})
