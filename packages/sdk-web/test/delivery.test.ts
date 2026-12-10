import { describe, expect, it, vi } from 'vitest'
import { Analytics } from '../src/index'
import { IdbQueue } from '../src/queue'
import { MemoryQueue } from '../src/queue-memory'
import { advance, boot, example, ids, mockFetch, newKey, ok, tick } from './helpers'

const fakeTimers = () => vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
const calls = (n: number, a: Analytics, name = 'e') => {
  for (let i = 0; i < n; i++) a.track(name, { i })
}

describe.each([
  ['IndexedDB', true],
  ['memory fallback', false],
])('delivery and response handling (%s)', (_name, useIdb) => {
  const setup = () => {
    if (!useIdb) vi.stubGlobal('indexedDB', undefined)
    fakeTimers()
  }

  describe('batching', () => {
    it('20 track calls make exactly one request with 20 events', async () => {
      setup()
      const net = mockFetch()
      calls(20, boot())
      await tick()
      expect(net.sent).toHaveLength(1)
      expect(net.sent[0].body.batch).toHaveLength(20)
    })

    it('3 calls are sent as one request after flushInterval', async () => {
      setup()
      const net = mockFetch()
      calls(3, boot())
      await advance(9_999)
      expect(net.sent).toHaveLength(0)
      await advance(1)
      expect(net.sent).toHaveLength(1)
      expect(net.sent[0].body.batch).toHaveLength(3)
      await advance(60_000)
      expect(net.sent).toHaveLength(1) // no timer runs with an empty queue
    })

    it('flushAt 5 and 12 calls give requests of 5, 5, then 2 after the interval', async () => {
      setup()
      const net = mockFetch()
      calls(12, boot({ flushAt: 5 }))
      await tick()
      expect(net.sent.map((s) => s.body.batch.length)).toEqual([5, 5])
      await advance(10_000)
      expect(net.sent.map((s) => s.body.batch.length)).toEqual([5, 5, 2])
    })

    it('only one request is in flight at a time', async () => {
      setup()
      let release: (() => void) | undefined
      const net = mockFetch(
        () =>
          new Promise<Response>((resolve) => {
            release = () => resolve(ok())
          }) as unknown as Response,
      )
      calls(15, boot({ flushAt: 5 }))
      await tick()
      expect(net.fn).toHaveBeenCalledTimes(1)
      for (let i = 0; i < 3; i++) {
        release!()
        await tick()
      }
      expect(net.fn).toHaveBeenCalledTimes(3)
      expect(net.maxInFlight()).toBe(1)
    })
  })

  describe('responses', () => {
    it('200 partial: batch removed, one warn for the rejected event, no retry', async () => {
      setup()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const net = mockFetch(() => example('200-partial'))
      calls(20, boot())
      await tick()
      await advance(120_000)
      expect(net.sent).toHaveLength(1)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0]).toEqual(['[pulse] rejected', 'invalid_event', expect.any(String)])
    })

    it('200 duplicate: batch removed', async () => {
      setup()
      const net = mockFetch(() => example('200-duplicate'))
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      calls(20, boot())
      await advance(120_000)
      expect(net.sent).toHaveLength(1)
    })

    it('503 with retryAfterSec 5: retried exactly 5 s later with the same messageIds, attempt 2', async () => {
      setup()
      const net = mockFetch((n) => (n === 0 ? example('503-unavailable') : ok()))
      calls(20, boot())
      await tick()
      expect(net.sent).toHaveLength(1)
      await advance(4_990)
      expect(net.sent).toHaveLength(1)
      await advance(10)
      expect(net.sent).toHaveLength(2)
      expect(ids(net.sent[1])).toEqual(ids(net.sent[0]))
      expect(net.sent[0].body.attempt).toBe(1)
      expect(net.sent[1].body.attempt).toBe(2)
      expect(net.sent[1].body.sentAt).not.toBe(net.sent[0].body.sentAt)
      await advance(120_000)
      expect(net.sent).toHaveLength(2)
    })

    it('429 with Retry-After 30: no request before 30 s', async () => {
      setup()
      const net = mockFetch((n) => (n === 0 ? example('429-rate-limited') : ok()))
      calls(20, boot())
      await tick()
      await advance(29_990)
      expect(net.sent).toHaveLength(1)
      await advance(10)
      expect(net.sent).toHaveLength(2)
    })

    it('retryAfterSec is capped at 1 hour', async () => {
      setup()
      const net = mockFetch((n) =>
        n === 0
          ? new Response(
              JSON.stringify({
                ok: false,
                error: { code: 'x', retryable: true, retryAfterSec: 999999 },
              }),
              { status: 503 },
            )
          : ok(),
      )
      calls(20, boot())
      await tick()
      await advance(3_599_000)
      expect(net.sent).toHaveLength(1)
      await advance(1_000)
      expect(net.sent).toHaveLength(2)
    })

    it('413 split: a 20-event batch becomes two of 10, a 1-event batch is dropped', async () => {
      setup()
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      const net = mockFetch((n) => (n === 0 ? example('413-too-large') : ok()))
      const a = boot()
      calls(20, a)
      await tick()
      expect(net.sent.map((s) => s.body.batch.length)).toEqual([20, 10, 10])
      expect(net.sent[1].body.attempt).toBe(1)
      const first = ids(net.sent[0])
      expect(ids(net.sent[1])).toEqual(first.slice(0, 10))
      expect(ids(net.sent[2])).toEqual(first.slice(10))

      const net2 = mockFetch(() => example('413-too-large'))
      boot().track('solo')
      await advance(10_000)
      expect(net2.sent).toHaveLength(1)
      await advance(120_000)
      expect(net2.sent).toHaveLength(1)
      expect(err).toHaveBeenCalled()
    })

    it('401 drops the batch and halts: no more requests, new calls are no-ops', async () => {
      setup()
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      const net = mockFetch(() => example('401-unauthorized'))
      const a = boot()
      calls(20, a)
      await tick()
      expect(net.sent).toHaveLength(1)
      expect(err).toHaveBeenCalledWith('[pulse]', 'write key rejected: unauthorized')
      calls(20, a)
      await advance(60_000)
      await a.flush()
      expect(net.sent).toHaveLength(1)
    })

    it('non-retryable error (any status) drops the batch', async () => {
      setup()
      const err = vi.spyOn(console, 'error').mockImplementation(() => {})
      const net = mockFetch(
        () =>
          new Response(
            JSON.stringify({ ok: false, error: { code: 'malformed_body', retryable: false } }),
            {
              status: 400,
            },
          ),
      )
      calls(20, boot())
      await advance(120_000)
      expect(net.sent).toHaveLength(1)
      expect(err).toHaveBeenCalled()
    })

    it('fetch rejection backs off 1,2,4,8,16,30 s (x0.5..1.5 jitter)', async () => {
      setup()
      const net = mockFetch(() => new TypeError('Failed to fetch') as unknown as Response)
      calls(20, boot())
      await tick()
      let prev = Date.now()
      for (let attempt = 1; attempt <= 6; attempt++) {
        const base = Math.min(30_000, 1000 * 2 ** (attempt - 1))
        const before = net.sent.length
        // Jump straight to the retry timer: exact delay, no polling loop (cheap under CPU load).
        await vi.advanceTimersToNextTimerAsync()
        await tick()
        expect(net.sent).toHaveLength(before + 1)
        const delay = Date.now() - prev
        prev = Date.now()
        expect(delay).toBeGreaterThanOrEqual(base * 0.5)
        expect(delay).toBeLessThanOrEqual(base * 1.5)
      }
      expect(net.sent[6].body.attempt).toBe(7)
    })

    it('an unknown error code with status 418 and retryable: true is retried (no status table)', async () => {
      setup()
      const net = mockFetch((n) =>
        n === 0
          ? new Response(
              JSON.stringify({ ok: false, error: { code: 'brand_new', retryable: true } }),
              {
                status: 418,
              },
            )
          : ok(),
      )
      calls(20, boot())
      await tick()
      await advance(1_600)
      expect(net.sent).toHaveLength(2)
    })

    it('non-JSON bodies: 502 is retried, 404 is dropped', async () => {
      setup()
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const net = mockFetch((n) => (n === 0 ? new Response('<html>', { status: 502 }) : ok()))
      calls(20, boot())
      await tick()
      await advance(1_600)
      expect(net.sent).toHaveLength(2)
      const net2 = mockFetch(() => new Response('nope', { status: 404 }))
      calls(20, boot())
      await tick()
      await advance(120_000)
      expect(net2.sent).toHaveLength(1)
    })
  })

  describe('queue', () => {
    it('cap: maxQueueSize 50, network down, 60 calls keep the 50 newest with one warn', async () => {
      setup()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const net = mockFetch(() => new TypeError('offline') as unknown as Response)
      const a = boot({ maxQueueSize: 50 })
      calls(60, a)
      await tick()
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0][0]).toMatch(/queue full, dropped \d+ oldest events/)
      net.fn.mockClear()
      mockFetch()
      const ok2 = mockFetch()
      await advance(60_000)
      const sentIds = ok2.sent.flatMap((s) => s.body.batch.map((e) => e.properties.i))
      expect(sentIds.length).toBe(50)
      expect(sentIds.sort((x, y) => x - y)).toEqual(Array.from({ length: 50 }, (_, i) => i + 10))
    })
  })
})

describe('IndexedDB persistence and fallback', () => {
  it('events queued by an earlier page are sent about 1 s after the next load', async () => {
    fakeTimers()
    const key = newKey()
    const net = mockFetch()
    const a = Analytics.load({ writeKey: key, host: 'https://ingest.test' })
    calls(3, a)
    await tick(100)
    a.destroy() // discarded without flushing
    const b = Analytics.load({ writeKey: key, host: 'https://ingest.test' })
    await tick()
    expect(net.sent).toHaveLength(0)
    await advance(1_000)
    expect(net.sent).toHaveLength(1)
    expect(net.sent[0].body.batch.map((e) => e.event)).toEqual(['e', 'e', 'e'])
    b.destroy()
  })

  it('a formed outbox batch survives a reload and is resent with the same messageIds', async () => {
    fakeTimers()
    const key = newKey()
    const down = mockFetch(() => new TypeError('offline') as unknown as Response)
    const a = Analytics.load({ writeKey: key, host: 'https://ingest.test' })
    calls(20, a)
    await tick()
    const first = ids(down.sent[0])
    await tick(300) // one IndexedDB transaction per queued event; let them all land
    a.destroy()
    const net = mockFetch()
    const b = Analytics.load({ writeKey: key, host: 'https://ingest.test' })
    await tick()
    await advance(2_000) // 1 s startup timer, then the batch's own backoff (<= 1.5 s)
    expect(net.sent).toHaveLength(1)
    expect(ids(net.sent[0])).toEqual(first)
    expect(net.sent[0].body.attempt).toBe(2)
    b.destroy()
  })

  it('a stalled indexedDB.open falls back to memory after 1 s', async () => {
    fakeTimers()
    vi.stubGlobal('indexedDB', { open: () => ({}) }) // never fires success or error
    const net = mockFetch()
    const a = boot()
    calls(2, a)
    const p = a.flush()
    await advance(1_000)
    await p
    expect(net.sent).toHaveLength(1)
  })
})

describe('queue implementations share one contract', () => {
  it.each([
    ['memory', () => new MemoryQueue(5)],
    ['indexeddb', () => new IdbQueue(newKey(), 5, false)],
  ])('%s', async (_n, make) => {
    const q = make()
    await q.ready
    const ev = (i: number) => ({ messageId: 'm' + i, type: 'track' })
    for (let i = 0; i < 3; i++) q.add(ev(i))
    const b = q.form(2)!
    expect(b.events.map((e) => e.messageId)).toEqual(['m0', 'm1'])
    expect([q.pending(), q.size()]).toEqual([1, 3])
    const [x, y] = q.replace(b.id, [[ev(0)], [ev(1)]])
    expect(q.batches().map((z) => z.id)).toEqual([x.id, y.id])
    q.remove(x.id)
    q.add(ev(3))
    q.add(ev(4))
    q.add(ev(5))
    expect(q.dropped).toBe(0)
    q.add(ev(6)) // 6 > 5 -> the oldest (batch y) goes first
    expect(q.dropped).toBe(1)
    expect(q.batches()).toHaveLength(0)
    expect(q.pending()).toBe(5)
    await q.settled()
  })

  it.each([
    ['memory', () => new MemoryQueue(5)],
    ['indexeddb', () => new IdbQueue(newKey(), 5, false)],
  ])(
    '%s: a batch that was sent is never trimmed (a shorter retry would double count)',
    async (_n, make) => {
      const q = make()
      await q.ready
      const ev = (i: number) => ({ messageId: 'm' + i, type: 'track' })
      for (let i = 0; i < 4; i++) q.add(ev(i))
      const b = q.form(4)!
      b.attempt = 1 // sent once; the ack may have been lost
      q.save(b)
      q.add(ev(4))
      q.add(ev(5)) // 6 > 5: the queued m4 goes, not m0 from the sent batch
      expect(q.dropped).toBe(1)
      expect(q.batches()[0]!.events.map((e) => e.messageId)).toEqual(['m0', 'm1', 'm2', 'm3'])
      expect(q.pending()).toBe(1)
      await q.settled()
    },
  )
})
