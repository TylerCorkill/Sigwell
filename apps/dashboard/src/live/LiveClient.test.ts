import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveServerMessage } from '@analytics/spec'
import { LiveClient, type LiveClientOptions } from './LiveClient'

class FakeWS {
  static instances: FakeWS[] = []
  readyState = 0
  sent: unknown[] = []
  closedWith: number | null = null
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  onerror: (() => void) | null = null
  constructor(public url: string) {
    FakeWS.instances.push(this)
  }
  send(d: string) {
    this.sent.push(JSON.parse(d))
  }
  close(code = 1000) {
    this.closedWith = code
    this.readyState = 3
  }
  // test helpers
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  frame(f: unknown) {
    this.onmessage?.({ data: typeof f === 'string' ? f : JSON.stringify(f) })
  }
  drop(code = 1006) {
    this.readyState = 3
    this.onclose?.({ code })
  }
}

/** Manual clock + scheduler. */
function makeClock() {
  let t = 1_000_000
  let id = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    now: () => t,
    setTimeout: ((fn: () => void, ms = 0) => {
      const i = ++id
      timers.set(i, { at: t + ms, fn })
      return i
    }) as unknown as typeof setTimeout,
    clearTimeout: ((i: number) => {
      timers.delete(i)
    }) as unknown as typeof clearTimeout,
    advance(ms: number) {
      const end = t + ms
      for (;;) {
        const next = [...timers.entries()]
          .filter(([, v]) => v.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0]
        if (!next) break
        timers.delete(next[0])
        t = Math.max(t, next[1].at)
        next[1].fn()
      }
      t = end
    },
    pending: () => timers.size,
  }
}

let clock: ReturnType<typeof makeClock>
function make(over: Partial<LiveClientOptions> = {}) {
  const client = new LiveClient({
    projectId: 'prj_a',
    checkAccess: async () => true,
    url: 'ws://test/api/live?project=prj_a',
    WebSocketImpl: FakeWS as unknown as typeof WebSocket,
    now: clock.now,
    random: () => 0.999999,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    ...over,
  })
  return client
}
const last = () => FakeWS.instances[FakeWS.instances.length - 1]!
const flush = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  FakeWS.instances = []
  clock = makeClock()
})

describe('LiveClient', () => {
  it('is lazy and sends subscribe / unsubscribe diffs with reference counting', () => {
    const c = make()
    expect(FakeWS.instances).toHaveLength(0)
    const u1 = c.subscribe(['all:1s'], () => {})
    expect(FakeWS.instances).toHaveLength(1)
    last().open()
    expect(last().sent).toEqual([{ v: 1, type: 'subscribe', channels: ['all:1s'] }])
    const u2 = c.subscribe(['all:1s', 'stream'], () => {})
    expect(last().sent[1]).toEqual({ v: 1, type: 'subscribe', channels: ['stream'] })
    u1()
    expect(last().sent).toHaveLength(2) // all:1s still used by the second subscriber
    u2()
    expect(last().sent[2]).toEqual({ v: 1, type: 'unsubscribe', channels: ['all:1s', 'stream'] })
  })

  it('ignores unknown types and v:2 frames without throwing, counting v mismatches', () => {
    const c = make()
    const got: LiveServerMessage[] = []
    c.subscribe(['all:1s'], (f) => got.push(f))
    const ws = last()
    ws.open()
    ws.frame({ v: 1, type: 'tick', channel: 'all:1s', t: 1, counts: {} })
    ws.frame({ v: 1, type: 'brand_new_thing' })
    ws.frame({ v: 2, type: 'tick' })
    ws.frame('not json')
    ws.frame({ nope: true })
    ws.frame('[1,2]')
    expect(got.map((f) => f.type)).toEqual(['tick'])
    expect(c.getState().ignoredFrames).toBe(1)
  })

  it('delivers hello to later subscribers immediately', () => {
    const c = make()
    c.subscribe(['all:10s'], () => {})
    last().open()
    last().frame({ v: 1, type: 'hello', projectId: 'prj_a' })
    const got: string[] = []
    c.subscribe(['stream'], (f) => got.push(f.type))
    expect(got).toEqual(['hello'])
  })

  it('does not replay a stale hello; reopens the socket so every subscriber gets a fresh one', () => {
    const c = make()
    const first: string[] = []
    c.subscribe(['all:10s'], (f) => first.push(f.type))
    const ws1 = last()
    ws1.open()
    ws1.frame({ v: 1, type: 'hello', projectId: 'prj_a', serverTime: 'old' })
    clock.advance(5 * 60_000) // the page was open for 5 minutes
    const got: string[] = []
    c.subscribe(['stream'], (f) => got.push(f.type))
    expect(got).toEqual([]) // the 5-minute-old hello is not replayed
    expect(ws1.closedWith).toBe(1000)
    const ws2 = last()
    expect(ws2).not.toBe(ws1)
    ws2.open()
    ws2.frame({ v: 1, type: 'hello', projectId: 'prj_a', serverTime: 'new' })
    expect(got).toEqual(['hello'])
    expect(first).toEqual(['hello', 'hello'])
  })

  it('pings every 30 s while open', () => {
    const c = make()
    c.subscribe(['all:1s'], () => {})
    last().open()
    clock.advance(30_000)
    expect(last().sent.filter((m) => (m as { type: string }).type === 'ping')).toHaveLength(1)
    clock.advance(60_000)
    expect(last().sent.filter((m) => (m as { type: string }).type === 'ping')).toHaveLength(3)
  })

  it('backs off with full jitter within [0, min(30s, 1s*2^n)] and resets after 60 s open', () => {
    const delays: number[] = []
    const c = make({ random: () => 0.999999 })
    c.subscribe(['all:1s'], () => {})
    // open once so failures do not trigger access checks
    for (let n = 0; n < 8; n++) {
      last().open()
      last().drop()
      const s = c.getState()
      delays.push(s.nextRetryAt! - clock.now())
      clock.advance(31_000)
    }
    delays.forEach((d, n) => {
      expect(d).toBeGreaterThan(0)
      expect(d).toBeLessThanOrEqual(Math.min(30_000, 1000 * 2 ** n))
    })
    expect(delays[7]).toBeGreaterThan(29_000) // capped at 30 s

    // stay open >= 60 s: attempt resets
    last().open()
    clock.advance(61_000)
    last().drop()
    expect(c.getState().nextRetryAt! - clock.now()).toBeLessThanOrEqual(1000)
  })

  it('random 0 gives an immediate retry', () => {
    const c = make({ random: () => 0 })
    c.subscribe(['all:1s'], () => {})
    last().open()
    last().drop()
    clock.advance(0)
    expect(FakeWS.instances).toHaveLength(2)
  })

  it('stops reconnecting on an error frame with close:true and code forbidden', () => {
    const c = make()
    c.subscribe(['all:1s'], () => {})
    last().open()
    last().frame({ v: 1, type: 'error', code: 'forbidden', message: 'x', close: true })
    expect(c.getState().status).toBe('forbidden')
    clock.advance(120_000)
    expect(FakeWS.instances).toHaveLength(1)
    c.subscribe(['stream'], () => {})
    expect(FakeWS.instances).toHaveLength(1)
  })

  it('re-sends the channel union after reconnect', () => {
    const c = make({ random: () => 0 })
    c.subscribe(['all:1s'], () => {})
    c.subscribe(['stream'], () => {})
    last().open()
    last().drop()
    clock.advance(0)
    const ws = last()
    expect(FakeWS.instances).toHaveLength(2)
    ws.open()
    expect(ws.sent).toEqual([{ v: 1, type: 'subscribe', channels: ['all:1s', 'stream'] }])
  })

  it('rotates the socket after 55 minutes with a close(1000) and an immediate reconnect', () => {
    const c = make()
    c.subscribe(['all:1s'], () => {})
    const first = last()
    first.open()
    clock.advance(55 * 60_000 - 1)
    expect(FakeWS.instances).toHaveLength(1)
    clock.advance(1)
    expect(first.closedWith).toBe(1000)
    expect(FakeWS.instances).toHaveLength(2)
    last().open()
    expect(last().sent[0]).toEqual({ v: 1, type: 'subscribe', channels: ['all:1s'] })
  })

  it('close code 4003 calls checkAccess and stops when it resolves false', async () => {
    const checkAccess = vi.fn(async () => false)
    const c = make({ checkAccess })
    c.subscribe(['all:1s'], () => {})
    last().open()
    last().drop(4003)
    expect(checkAccess).toHaveBeenCalledTimes(1)
    await flush()
    expect(c.getState().status).toBe('forbidden')
    clock.advance(120_000)
    expect(FakeWS.instances).toHaveLength(1)
  })

  it('close code 4003 keeps reconnecting when checkAccess resolves true', async () => {
    const checkAccess = vi.fn(async () => true)
    const c = make({ checkAccess, random: () => 0 })
    c.subscribe(['all:1s'], () => {})
    last().open()
    last().drop(4003)
    await flush()
    clock.advance(0)
    expect(FakeWS.instances).toHaveLength(2)
    expect(c.getState().status).not.toBe('forbidden')
  })

  it('calls checkAccess after 3 consecutive opens that never succeed', async () => {
    const checkAccess = vi.fn(async () => false)
    const c = make({ checkAccess, random: () => 0 })
    c.subscribe(['all:1s'], () => {})
    last().drop()
    clock.advance(0)
    last().drop()
    clock.advance(0)
    expect(checkAccess).not.toHaveBeenCalled()
    last().drop()
    expect(checkAccess).toHaveBeenCalledTimes(1)
    await flush()
    expect(c.getState().status).toBe('forbidden')
  })

  it('closes the socket 10 s after the last unsubscribe, and cancels if someone subscribes first', () => {
    const c = make()
    const u = c.subscribe(['all:1s'], () => {})
    const ws = last()
    ws.open()
    u()
    clock.advance(9_999)
    expect(ws.closedWith).toBeNull()
    const u2 = c.subscribe(['all:1s'], () => {})
    clock.advance(20_000)
    expect(ws.closedWith).toBeNull()
    u2()
    clock.advance(10_000)
    expect(ws.closedWith).toBe(1000)
    expect(c.getState().status).toBe('closed')
    expect(FakeWS.instances).toHaveLength(1)
    c.subscribe(['all:1s'], () => {}) // reopens lazily
    expect(FakeWS.instances).toHaveLength(2)
  })

  it('getState returns the same object until something changes', () => {
    const c = make()
    const a = c.getState()
    expect(c.getState()).toBe(a)
    const cb = vi.fn()
    c.onStateChange(cb)
    c.subscribe(['all:1s'], () => {})
    expect(cb).toHaveBeenCalled()
    expect(c.getState()).not.toBe(a)
    c.close()
    expect(c.getState().status).toBe('closed')
  })
})
