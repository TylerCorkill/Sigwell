/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Analytics } from '../src/index'
import { advance, boot, mockFetch, newKey, ok, tick } from './helpers'

function stubNav(name: string, value: unknown) {
  const had = Object.getOwnPropertyDescriptor(navigator, name)
  Object.defineProperty(navigator, name, { value, configurable: true, writable: true })
  onTestFinished(() => {
    if (had) Object.defineProperty(navigator, name, had)
    else delete (navigator as any)[name]
  })
}

const fake = () => vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
const calls = (n: number, a: Analytics) => {
  for (let i = 0; i < n; i++) a.track('e', { i })
}
const pagehide = () => window.dispatchEvent(new Event('pagehide'))

describe('page hide', () => {
  it('beacons queued events synchronously with the writeKey in the body', () => {
    const net = mockFetch()
    const beacon = vi.fn(() => true)
    stubNav('sendBeacon', beacon)
    const key = newKey()
    const a = Analytics.load({ writeKey: key, host: 'https://ingest.test' })
    calls(7, a)
    pagehide()
    expect(beacon).toHaveBeenCalledTimes(1)
    const [url, body] = beacon.mock.calls[0] as unknown as [string, string]
    expect(url).toBe('https://ingest.test/v1/batch')
    expect(typeof body).toBe('string')
    const parsed = JSON.parse(body)
    expect(parsed.writeKey).toBe(key)
    expect(parsed.batch).toHaveLength(7)
    expect(parsed.attempt).toBe(1)
    expect(net.sent).toHaveLength(0)
    a.destroy()
  })

  it('also fires on visibilitychange to hidden, not to visible', () => {
    mockFetch()
    const beacon = vi.fn(() => true)
    stubNav('sendBeacon', beacon)
    const a = boot()
    calls(2, a)
    document.dispatchEvent(new Event('visibilitychange')) // happy-dom: visible
    expect(beacon).not.toHaveBeenCalled()
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(beacon).toHaveBeenCalledTimes(1)
  })

  it('accepted beacons leave nothing behind for the next page load', async () => {
    fake()
    const key = newKey()
    stubNav(
      'sendBeacon',
      vi.fn(() => true),
    )
    const a = Analytics.load({ writeKey: key, host: 'https://ingest.test' })
    calls(7, a)
    pagehide()
    await tick(300)
    a.destroy()
    const net = mockFetch()
    const b = Analytics.load({ writeKey: key, host: 'https://ingest.test' })
    await tick()
    await advance(5_000)
    expect(net.sent).toHaveLength(0)
    b.destroy()
  })

  it('a refused beacon leaves the batch in IndexedDB for the next page load', async () => {
    fake()
    const key = newKey()
    stubNav(
      'sendBeacon',
      vi.fn(() => false),
    )
    const a = Analytics.load({ writeKey: key, host: 'https://ingest.test' })
    calls(7, a)
    pagehide()
    await tick(300)
    a.destroy()
    const net = mockFetch()
    const b = Analytics.load({ writeKey: key, host: 'https://ingest.test' })
    await tick()
    await advance(1_000)
    expect(net.sent).toHaveLength(1)
    expect(net.sent[0].body.batch).toHaveLength(7)
    b.destroy()
  })

  it('does not beacon the batch whose fetch is in flight, but beacons the others', async () => {
    fake()
    mockFetch(() => new Promise<Response>(() => {}) as unknown as Response)
    const beacon = vi.fn(() => true)
    stubNav('sendBeacon', beacon)
    const a = boot({ flushAt: 5 })
    calls(10, a) // batch 1 goes out via fetch (never answered), batch 2 waits
    await tick()
    calls(2, a) // plus 2 not yet batched
    pagehide()
    expect(beacon).toHaveBeenCalledTimes(2)
    const sizes = beacon.mock.calls.map(
      (c) => JSON.parse((c as unknown as [string, string])[1]).batch.length,
    )
    expect(sizes).toEqual([5, 2])
  })

  it('falls back to fetch keepalive when sendBeacon is missing', async () => {
    stubNav('sendBeacon', undefined)
    const net = mockFetch()
    const a = boot()
    calls(3, a)
    pagehide()
    await tick()
    expect(net.sent).toHaveLength(1)
    expect(net.sent[0].init.keepalive).toBe(true)
  })

  it('the online event retries a backed-off batch immediately', async () => {
    fake()
    const net = mockFetch((n) =>
      n === 0 ? (new TypeError('offline') as unknown as Response) : ok(),
    )
    const a = boot()
    calls(20, a)
    await tick()
    expect(net.sent).toHaveLength(1)
    window.dispatchEvent(new Event('online'))
    await tick()
    expect(net.sent).toHaveLength(2)
  })
})

describe('navigator.locks', () => {
  it('another holder of the lock prevents sending; sending resumes once it is free', async () => {
    fake()
    const held = new Set<string>()
    stubNav('locks', {
      request: async (name: string, _o: unknown, cb: (l: unknown) => Promise<unknown>) => {
        if (held.has(name)) return cb(null)
        held.add(name)
        try {
          return await cb({ name })
        } finally {
          held.delete(name)
        }
      },
    })
    const net = mockFetch()
    const key = newKey()
    held.add('pulse-sdk-flush-' + key) // "another tab" is sending
    const a = Analytics.load({ writeKey: key, host: 'https://ingest.test' })
    calls(20, a)
    await tick()
    await a.flush()
    expect(net.sent).toHaveLength(0)
    held.clear()
    await advance(10_000) // re-armed flushInterval timer
    expect(net.sent).toHaveLength(1)
    a.destroy()
  })
})
