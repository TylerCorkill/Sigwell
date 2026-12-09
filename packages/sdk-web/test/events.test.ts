/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from 'vitest'
import { Analytics } from '../src/index'
import { boot, mockFetch, newKey, tick, type Sent } from './helpers'

const all = (sent: Sent[]) => sent.flatMap((s) => s.body.batch)

async function run(f: (a: Analytics) => void | Promise<void>, opts = {}) {
  const net = mockFetch()
  const a = boot(opts)
  await f(a)
  await a.flush()
  return { a, net, events: all(net.sent) }
}

describe('event building', () => {
  it('builds the six call types', async () => {
    const { events } = await run((a) => {
      a.page('Pricing', { plan: 'x' })
      a.track('signed_up', { method: 'github' })
      a.identify('usr_1', { plan: 'free' })
      a.group('acct_1', { name: 'Acme' })
      a.alias('usr_2')
    })
    expect(events.map((e) => e.type)).toEqual(['page', 'track', 'identify', 'group', 'alias'])
    expect(events[0]).toMatchObject({
      name: 'Pricing',
      properties: { path: '/', plan: 'x' },
      context: { page: { path: '/' }, session: { start: true }, seq: 0 },
    })
    expect(events[0]).not.toHaveProperty('event')
    expect(events[1]).toMatchObject({ event: 'signed_up', properties: { method: 'github' } })
    expect(events[3]).toMatchObject({
      groupId: 'acct_1',
      groupType: 'company',
      traits: { name: 'Acme' },
    })
    expect(events[4]).toMatchObject({ userId: 'usr_2', previousId: 'usr_1' })
  })

  it('messageIds are UUIDv7 with the current time in the first 48 bits', async () => {
    const before = Date.now()
    const { events } = await run((a) => {
      for (let i = 0; i < 5; i++) a.track('x')
    })
    for (const e of events) {
      expect(e.messageId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      )
      const ms = parseInt(e.messageId.replace(/-/g, '').slice(0, 12), 16)
      expect(Math.abs(ms - before)).toBeLessThan(5000)
      expect(Math.abs(ms - Date.now())).toBeLessThanOrEqual(5000)
    }
    expect(new Set(events.map((e) => e.messageId)).size).toBe(5)
  })

  it('campaign comes from the current location.search; page props merge over defaults', async () => {
    history.replaceState(
      null,
      '',
      '/pricing?utm_source=google&utm_medium=cpc&utm_campaign=w&utm_term=t&utm_content=c',
    )
    const { events } = await run((a) => a.page(undefined, { path: '/custom' }))
    history.replaceState(null, '', '/')
    expect(events[0].context.campaign).toEqual({
      source: 'google',
      medium: 'cpc',
      name: 'w',
      term: 't',
      content: 'c',
    })
    expect(events[0].properties.path).toBe('/custom')
    expect(events[0].context.page.path).toBe('/pricing')
    expect(events[0].context.page.search).toContain('utm_source=google')
    expect(events[0]).not.toHaveProperty('name')
  })

  it('omits campaign without utm params, merges options.context and honours options.timestamp', async () => {
    const { events } = await run((a) =>
      a.track(
        'x',
        {},
        {
          timestamp: new Date('2026-01-02T03:04:05Z'),
          context: { consent: { categories: { analytics: true } }, seq: 99 },
        },
      ),
    )
    expect(events[0].context).not.toHaveProperty('campaign')
    expect(events[0].context.consent).toEqual({ categories: { analytics: true } })
    expect(events[0].context.seq).toBe(99)
    expect(events[0].timestamp).toBe('2026-01-02T03:04:05.000Z')
  })

  it('sends batch context with library, locale, timezone and screen', async () => {
    const { net } = await run((a) => a.track('x'))
    const c = net.sent[0].body.context as any
    expect(c.library.name).toBe('analytics-web')
    expect(c.library.version).toBe('0.1.0')
    expect(c.userAgent).toBe(navigator.userAgent)
    expect(typeof c.timezone).toBe('string')
    expect(c.screen).toHaveProperty('width')
    const h = net.sent[0].init.headers as Record<string, string>
    expect(h.Authorization).toMatch(/^Basic /)
    expect(net.sent[0].init.keepalive).toBe(true)
    expect(net.sent[0].url).toBe('https://ingest.test/v1/batch')
    expect(net.sent[0].body.attempt).toBe(1)
  })
})

describe('seq', () => {
  it('increments per enqueued event, persists across reload, skips invalid and sampled-out, resets to 0', async () => {
    const net = mockFetch()
    const key = newKey()
    const a = Analytics.load({
      writeKey: key,
      host: 'https://ingest.test',
      sampling: { noisy: 0.25 },
    })
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    a.track('a')
    a.track('$bad')
    a.track('')
    a.track('b', {}, { timestamp: 'nope' })
    vi.spyOn(Math, 'random').mockReturnValue(0.9)
    a.track('noisy') // dropped
    vi.spyOn(Math, 'random').mockReturnValue(0.1)
    a.track('noisy') // kept
    expect(err).toHaveBeenCalledTimes(3)
    await a.flush()
    expect(all(net.sent).map((e) => e.context.seq)).toEqual([0, 1])
    expect(all(net.sent)[1].context.sampling).toEqual({ rate: 0.25 })
    expect(all(net.sent)[0].context).not.toHaveProperty('sampling')
    a.destroy()

    const b = Analytics.load({ writeKey: key, host: 'https://ingest.test' })
    b.track('c')
    await b.flush()
    expect(all(net.sent).at(-1)!.context.seq).toBe(2)
    b.reset()
    b.track('d')
    await b.flush()
    expect(all(net.sent).at(-1)!.context.seq).toBe(0)
    b.destroy()
  })

  it('identify is never sampled', async () => {
    const { events } = await run((a) => a.identify('u'), { sampling: { identify: 0.01 } })
    expect(events).toHaveLength(1)
  })
})

describe('session', () => {
  const fake = () => vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })

  it('starts, keeps within 30 min, renews after 30 min of inactivity', async () => {
    fake()
    vi.setSystemTime(new Date(2026, 11, 8, 10, 0, 0))
    const net = mockFetch()
    const a = boot()
    a.track('1')
    vi.setSystemTime(new Date(2026, 11, 8, 10, 29, 0))
    a.track('2')
    vi.setSystemTime(new Date(2026, 11, 8, 10, 58, 0)) // 29 min after event 2
    a.track('3')
    vi.setSystemTime(new Date(2026, 11, 8, 11, 29, 0)) // 31 min after event 3
    a.track('4')
    await a.flush()
    const s = all(net.sent).map((e) => e.context.session)
    expect(s[0]).toEqual({ id: expect.stringMatching(/^sess_[0-9a-z]{16}$/), start: true })
    expect(s[1]).toEqual({ id: s[0].id })
    expect(s[2]).toEqual({ id: s[0].id })
    expect(s[3].start).toBe(true)
    expect(s[3].id).not.toBe(s[0].id)
  })

  it('a new local calendar day starts a new session', async () => {
    fake()
    vi.setSystemTime(new Date(2026, 11, 8, 23, 50, 0))
    const net = mockFetch()
    const a = boot()
    a.track('1')
    vi.setSystemTime(new Date(2026, 11, 9, 0, 10, 0))
    a.track('2')
    await a.flush()
    const s = all(net.sent).map((e) => e.context.session)
    expect(s[1].start).toBe(true)
    expect(s[1].id).not.toBe(s[0].id)
  })

  it('reset starts a new session', async () => {
    const { a, net } = await run((a) => {
      a.track('1')
      a.reset()
      a.track('2')
    })
    void a
    const s = all(net.sent).map((e) => e.context.session)
    expect(s[1].start).toBe(true)
    expect(s[1].id).not.toBe(s[0].id)
  })
})

describe('identity', () => {
  it('group adds context.groups, caps at 5 types, reset clears groups/userId and changes anonymousId', async () => {
    const net = mockFetch()
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const a = boot()
    const anon = a.getAnonymousId()
    expect(anon).toMatch(/^[0-9a-f-]{36}$/)
    a.track('before')
    a.identify('usr_1')
    a.group('acct_1')
    a.track('after')
    for (const t of ['t1', 't2', 't3', 't4']) a.group('g_' + t, undefined, { groupType: t })
    expect(err).not.toHaveBeenCalled()
    a.group('g6', undefined, { groupType: 't5' })
    expect(err).toHaveBeenCalledTimes(1)
    a.track('last')
    await a.flush()
    const ev = all(net.sent)
    expect(ev[0]).not.toHaveProperty('userId')
    expect(ev[0].context).not.toHaveProperty('groups')
    expect(ev[1]).toMatchObject({ type: 'identify', userId: 'usr_1', anonymousId: anon })
    expect(ev[3].context.groups).toEqual({ company: 'acct_1' })
    expect(ev[3].userId).toBe('usr_1')
    expect(Object.keys(ev.at(-1)!.context.groups)).toHaveLength(5)
    expect(ev.at(-2)).toMatchObject({ type: 'group', groupId: 'g6', groupType: 't5' })

    a.reset()
    expect(a.getAnonymousId()).not.toBe(anon)
    a.track('fresh')
    await a.flush()
    const f = all(net.sent).at(-1)!
    expect(f).not.toHaveProperty('userId')
    expect(f.context).not.toHaveProperty('groups')
    expect(f.anonymousId).toBe(a.getAnonymousId())
  })

  it('alias previousId: argument, else userId, else anonymousId; persists new userId', async () => {
    const { events } = await run((a) => {
      a.alias('usr_a') // no userId yet -> anonymousId
      a.alias('usr_b') // -> usr_a
      a.alias('usr_c', 'explicit')
      a.track('x')
    })
    expect(events[0].previousId).toBe(events[0].anonymousId)
    expect(events[1].previousId).toBe('usr_a')
    expect(events[2].previousId).toBe('explicit')
    expect(events[3].userId).toBe('usr_c')
  })

  it('reset with 3 queued events sends them with the old anonymousId', async () => {
    const net = mockFetch()
    const a = boot()
    const old = a.getAnonymousId()
    a.track('1')
    a.track('2')
    a.track('3')
    a.reset()
    a.track('4')
    await a.flush()
    const ev = all(net.sent)
    expect(ev.slice(0, 3).every((e) => e.anonymousId === old)).toBe(true)
    expect(ev[3].anonymousId).not.toBe(old)
  })

  it('works in memory when localStorage throws', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    const { events } = await run((a) => {
      a.track('1')
      a.track('2')
    })
    expect(events.map((e) => e.context.seq)).toEqual([0, 1])
    expect(events[0].anonymousId).toBe(events[1].anonymousId)
  })
})

describe('validation and robustness', () => {
  it('rejects bad input with console.error and sends nothing', async () => {
    const net = mockFetch()
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const a = boot()
    a.track('$foo')
    a.track('')
    a.track('x'.repeat(256))
    a.track('x', {}, { timestamp: 'nope' })
    a.identify()
    a.group('')
    a.group('a', undefined, { groupType: 'Bad Type' })
    a.alias('')
    a.track('big', { blob: 'x'.repeat(33_000) })
    expect(err).toHaveBeenCalledTimes(9)
    await a.flush()
    expect(net.sent).toHaveLength(0)
    a.track('ok')
    await a.flush()
    expect(all(net.sent)[0].context.seq).toBe(0)
    expect(all(net.sent)[0].context.session.start).toBe(true)
  })

  it('never throws, even when indexedDB.open and localStorage.setItem throw', async () => {
    mockFetch()
    vi.stubGlobal('indexedDB', {
      open() {
        throw new Error('nope')
      },
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('nope')
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const a = boot()
    const circular: any = {}
    circular.self = circular
    expect(() => {
      a.track('a', circular)
      a.page()
      a.identify('u')
      a.group('g')
      a.alias('v')
      a.reset()
    }).not.toThrow()
    await expect(a.flush()).resolves.toBeUndefined()
  })

  it('validates config once per bad option and uses defaults', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const net = mockFetch()
    const a = boot({ flushAt: 500, flushInterval: -1, host: 'https://x.test///' })
    expect(err).toHaveBeenCalledTimes(2)
    for (let i = 0; i < 20; i++) a.track('x') // default flushAt is 20
    await tick()
    expect(net.sent).toHaveLength(1)
    expect(net.sent[0].url).toBe('https://x.test/v1/batch')
    const bad = boot({ host: 'ftp://x', maxQueueSize: 3, flushAt: 10, sampling: { a: 2 } })
    void bad
    expect(err).toHaveBeenCalledTimes(2 + 3)
  })

  it('invalid writeKey returns a no-op instance with one console.error', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    const net = mockFetch()
    const a = Analytics.load({ writeKey: 'nope' })
    a.track('x')
    a.page()
    expect(err).toHaveBeenCalledTimes(1)
    expect(a.getAnonymousId()).toBe('')
    await a.flush()
    expect(net.sent).toHaveLength(0)
  })

  it('load twice with the same key returns the same instance', () => {
    const key = newKey()
    const a = Analytics.load({ writeKey: key })
    expect(Analytics.load({ writeKey: key })).toBe(a)
    a.destroy()
  })
})
