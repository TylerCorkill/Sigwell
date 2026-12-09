import { describe, expect, it, vi } from 'vitest'
import type { LiveEvent, LiveServerMessage } from '@analytics/spec'
import { LiveStreamModel, MAX_BUFFER, MAX_ROWS } from './useLiveStream'

// Server time S0 is the second the first hello arrives in; the local clock starts at the same
// instant (offset 0) unless a test says otherwise.
const H = 1_800_000_005
const frame = (f: Record<string, unknown>) => ({ v: 1, ...f }) as unknown as LiveServerMessage

function setup(opts: { offsetMs?: number; onRollupDelta?: () => void } = {}) {
  let local = H * 1000 + 250 - (opts.offsetMs ?? 0)
  const m = new LiveStreamModel({ now: () => local, onRollupDelta: opts.onRollupDelta })
  const advance = (ms: number) => {
    local += ms
  }
  const hello = (helloSec: number, buckets: [number, number][]) =>
    m.handleFrame(
      frame({
        type: 'hello',
        projectId: 'prj',
        serverTime: new Date(helloSec * 1000 + 250).toISOString(),
        backfill: { channel: 'all:10s', buckets },
      }),
    )
  const tick = (t: number, counts: Record<string, number>) =>
    m.handleFrame(frame({ type: 'tick', channel: 'all:1s', t, counts }))
  return { m, advance, hello, tick, setLocal: (ms: number) => (local = ms) }
}

/** 10/s for every 10 s bucket from `from` (inclusive) to the bucket containing H. */
function flatBackfill(from: number): [number, number][] {
  const out: [number, number][] = []
  for (let b = Math.floor(from / 10) * 10; b < H; b += 10) {
    // The bucket that contains H holds only its seconds before H.
    out.push([b, Math.min(10, H - b) * 10])
  }
  return out
}

const ev = (id: string, event = 'a', receivedAt = '2026-12-08T10:00:00.000Z'): LiveEvent => ({
  messageId: id,
  event,
  timestamp: receivedAt,
  receivedAt,
  who: 'anon:abcd1234',
  country: 'US',
})
const eventsFrame = (events: LiveEvent[], dropped = 0) =>
  frame({ type: 'events', channel: 'stream', events, dropped })

describe('server clock and 60 s counter', () => {
  it('applies the server clock offset to nowSec', () => {
    const { m, hello, setLocal } = setup({ offsetMs: 3000 })
    hello(H, [])
    expect(m.clock.helloSec()).toBe(H)
    expect(m.clock.nowSec()).toBe(H) // local is 3 s behind the server, corrected
    setLocal(H * 1000 + 250 - 3000 + 4000)
    expect(m.clock.nowSec()).toBe(H + 4)
  })

  it('sums ticks and the prorated backfill; ticks before H are ignored (no double count)', () => {
    const { m, hello, tick } = setup()
    hello(H, flatBackfill(H - 900))
    expect(m.counter(H + 0).current).toBe(600) // 60 s of backfill at 10/s, bucket containing H included
    tick(H - 1, { a: 100 }) // belongs to the backfill: ignored
    expect(m.counter(H).current).toBe(600)
    for (let s = H; s < H + 10; s++) tick(s, { a: 2, b: 1 })
    // window H-50 … H+9: 50 s of backfill (500) + 10 s of ticks (30)
    expect(m.counter(H + 10)).toMatchObject({ current: 530 })
    expect(m.perSecond.total(H - 1)).toBe(0)
  })

  it('does not prorate the hello bucket with the ticks that were added to it', () => {
    const { m, hello, tick } = setup()
    // H = ...005: the bucket ...000 holds 50 events for its 5 seconds before H.
    hello(H, [[H - 5, 50]])
    for (let s = H; s < H + 5; s++) tick(s, { a: 1000 })
    // window H-55 … H+4 would include the whole bucket: backfill share is 50, ticks 5000
    expect(m.counter(H + 5).current).toBe(50 + 5000)
    expect(m.buckets.get(H - 5)).toBe(50 + 5000) // the drawn bar does include ticks
  })

  it('computes the previous 60 s with the same rules', () => {
    const { m, hello, tick } = setup()
    hello(H, flatBackfill(H - 900))
    for (let s = H; s < H + 60; s++) tick(s, { a: 20 })
    // N = H + 60: current = 60 ticks × 20; previous = H-60 … H-1 = backfill 60 × 10
    expect(m.counter(H + 60)).toEqual({ current: 1200, previous: 600 })
  })

  it('falls to 0 without any new frame', () => {
    const { m, hello, tick } = setup()
    hello(H, [])
    for (let s = H; s < H + 5; s++) tick(s, { a: 4 })
    expect(m.counter(H + 5).current).toBe(20)
    expect(m.counter(H + 65).current).toBe(0) // all five seconds are older than 60 s
  })

  it('after a reconnect hello the gap comes from the new backfill, not the old ticks', () => {
    const { m, hello, tick } = setup()
    hello(H, [])
    for (let s = H; s < H + 10; s++) tick(s, { a: 5 }) // 50 events, seconds H … H+9
    // Socket gone for 20 s; the new hello is at H+30 and its backfill knows seconds H … H+29.
    const H2 = H + 30
    hello(H2, [
      [1_800_000_000, 25], // seconds …000-…004 are before H (5 s, 25 events), …005-…009 ticked
      [1_800_000_010, 0],
      [1_800_000_020, 0],
      [1_800_000_030, 0],
    ])
    // Seconds < H2 now come from the backfill only: 10 s of ticks (50) are replaced by the
    // bucket values (not added to them). Window H2-60 … H2-1 = 1799999975 … 1800000034.
    // Backfill share: bucket …000 has 5 of its 10 seconds ... < H2? all 10 are, so 25/10 per second.
    const c = m.counter(H2).current
    expect(c).toBe(25) // only the backfill's 25 events, not 25 + 50
  })
})

describe('bars and peak', () => {
  it('draws 90 complete buckets (not the one in progress), marks backfill vs live', () => {
    const { m, hello, tick } = setup()
    hello(H, flatBackfill(H - 900))
    for (let s = H; s < H + 25; s++) tick(s, { a: 1 })
    const nowSec = H + 25 // 1800000030: in-progress bucket starts at …030
    const { bars } = m.bars(nowSec)
    expect(bars).toHaveLength(90)
    expect(bars.at(-1)!.start).toBe(1_800_000_020)
    expect(bars[0]!.start).toBe(1_800_000_020 - 890)
    // buckets starting before H are backfill-coloured, the rest live
    expect(bars.find((b) => b.start === 1_800_000_000)!.live).toBe(false)
    expect(bars.find((b) => b.start === 1_800_000_010)!.live).toBe(true)
  })

  it('peak ignores the bucket in progress and prefers the newest on ties', () => {
    const { m, hello, tick } = setup()
    hello(H, [
      [1_800_000_000, 0],
      [1_799_999_990, 80],
      [1_799_999_980, 80],
    ])
    for (let s = H + 5; s < H + 15; s++) tick(s, { a: 1 }) // bucket …010: 10 events
    // in-progress bucket …020 gets a huge count but must not count
    tick(1_800_000_021, { a: 5000 })
    const { peak } = m.bars(1_800_000_025)
    expect(peak).toMatchObject({ count: 80, perSec: 8, start: 1_799_999_990 })
  })

  it('has no peak when everything is 0', () => {
    const { m, hello } = setup()
    hello(H, [])
    expect(m.bars(H + 10).peak).toBeNull()
  })
})

describe('per-event window and coverageStart', () => {
  it('counts the sliding 900 s window and 30 s sub-totals, from ticks only', () => {
    const { m, hello, tick } = setup()
    hello(H, flatBackfill(H - 900))
    const N = H + 1000
    tick(N - 900, { a: 1 }) // oldest second in the window: sub-total 0
    tick(N - 871, { a: 2 }) // sub-total 0 (offset 29)
    tick(N - 870, { a: 4, b: 7 }) // sub-total 1
    tick(N - 1, { a: 8 }) // newest: sub-total 29
    tick(N - 901, { a: 1000 }) // out of the window
    const stats = m.eventStats(N)
    const a = stats.get('a')!
    expect(a.count).toBe(1 + 2 + 4 + 8)
    expect(a.spark).toHaveLength(30)
    expect(a.spark[0]).toBe(3)
    expect(a.spark[1]).toBe(4)
    expect(a.spark[29]).toBe(8)
    expect(stats.get('b')!.count).toBe(7)
    // backfill never contributes to per-event counts
    expect([...stats.keys()].sort()).toEqual(['a', 'b'])
  })

  it('keeps coverageStart across a gap of 60 s or less, resets it after a longer gap', () => {
    const { m, hello, tick, advance } = setup()
    m.setStatus('connecting')
    m.setStatus('open')
    hello(H, [])
    expect(m.coverageStart).toBe(H)
    tick(H, { a: 3 })

    // 60 s gap exactly: kept
    m.setStatus('reconnecting')
    advance(60_000)
    m.setStatus('open')
    hello(H + 60, [])
    expect(m.coverageStart).toBe(H)
    expect(m.eventStats(H + 61).get('a')!.count).toBe(3)

    // 61 s gap: reset, earlier counts no longer shown
    m.setStatus('offline')
    advance(61_000)
    m.setStatus('open')
    hello(H + 121, [])
    expect(m.coverageStart).toBe(H + 121)
    expect(m.eventStats(H + 122).size).toBe(0)
  })

  it('shows "since" until the window is full, then 15 min', () => {
    const { m, hello } = setup()
    expect(m.sinceSec(H)).toBeNull() // no coverage yet
    hello(H, [])
    expect(m.sinceSec(H + 899)).toBe(H)
    expect(m.sinceSec(H + 900)).toBeNull()
  })

  it('does not process the same hello twice (LiveClient replays it to new subscribers)', () => {
    const { m, hello, advance } = setup()
    m.setStatus('open')
    hello(H, [[H - 5, 10]])
    advance(5000)
    hello(H, [[H - 5, 999]]) // same serverTime: ignored
    expect(m.clock.nowSec()).toBe(H + 5)
    expect(m.buckets.get(H - 5)).toBe(10)
  })
})

describe('chips', () => {
  it('orders the union of known and seen names by 15-min count, then name', () => {
    const { m, hello, tick } = setup()
    hello(H, [])
    tick(H, { b: 5, c: 1 })
    tick(H + 1, { c: 9 })
    m.handleFrame(eventsFrame([ev('1', 'zeta')]))
    expect(m.chipNames(['alpha', 'b'], H + 5)).toEqual(['c', 'b', 'alpha', 'zeta'])
  })
})

describe('stream rows, pause and buffer', () => {
  it('prepends events newest first, keeps 200 rows, de-duplicates by messageId', () => {
    const { m, hello } = setup()
    hello(H, [])
    m.handleFrame(
      eventsFrame([
        ev('old', 'a', '2026-12-08T10:00:00.000Z'),
        ev('new', 'a', '2026-12-08T10:00:02.000Z'),
      ]),
    )
    expect(m.rows.map((r) => r.messageId)).toEqual(['new', 'old'])
    m.handleFrame(eventsFrame([ev('new'), ev('x', 'a', '2026-12-08T10:00:03.000Z')]))
    expect(m.rows.map((r) => r.messageId)).toEqual(['x', 'new', 'old'])
    const many = Array.from({ length: 100 }, (_, i) => ev(`m${i}`))
    m.handleFrame(eventsFrame(many))
    m.handleFrame(eventsFrame(many.map((e) => ({ ...e, messageId: `n${e.messageId}` }))))
    m.handleFrame(eventsFrame(many.map((e) => ({ ...e, messageId: `o${e.messageId}` }))))
    expect(m.rows).toHaveLength(MAX_ROWS)
    // a dropped row's id can come back (it is no longer in the table)
    m.handleFrame(eventsFrame([ev('old')]))
    expect(m.rows[0]!.messageId).toBe('old')
  })

  it('accumulates the server "dropped" count', () => {
    const { m, hello } = setup()
    hello(H, [])
    m.handleFrame(eventsFrame([ev('1')], 5))
    m.handleFrame(eventsFrame([ev('2')], 3))
    expect(m.serverSkipped).toBe(8)
  })

  it('freezes the table while paused, buffers everything and prepends it on resume', () => {
    const { m, hello, tick } = setup()
    hello(H, [])
    m.handleFrame(eventsFrame([ev('1')]))
    m.pause()
    m.handleFrame(eventsFrame([ev('2', 'a', '2026-12-08T10:00:01.000Z')]))
    m.handleFrame(eventsFrame([ev('3', 'hidden_one', '2026-12-08T10:00:02.000Z')]))
    tick(H + 1, { a: 1 }) // aggregates keep updating
    expect(m.rows.map((r) => r.messageId)).toEqual(['1'])
    expect(m.bufferedCount).toBe(2) // hidden events count too
    expect(m.perSecond.total(H + 1)).toBe(1)
    m.resume()
    expect(m.rows.map((r) => r.messageId)).toEqual(['3', '2', '1'])
    expect(m.bufferedCount).toBe(0)
    expect(m.skippedWhilePaused).toBe(0)
  })

  it('caps the buffer at 1000 (dropping the oldest), reports the skipped count until the next pause', () => {
    const { m, hello } = setup()
    hello(H, [])
    m.pause()
    for (let i = 0; i < 12; i++) {
      const batch = Array.from({ length: 100 }, (_, j) => ev(`b${i}-${j}`, j % 2 ? 'hidden' : 'a'))
      m.handleFrame(eventsFrame(batch))
    }
    expect(m.bufferedCount).toBe(MAX_BUFFER)
    m.resume()
    expect(m.skippedWhilePaused).toBe(200)
    expect(m.rows).toHaveLength(MAX_ROWS)
    m.pause()
    expect(m.skippedWhilePaused).toBe(0)
  })
})

describe('rollup_delta and other frames', () => {
  it('adds up frames for the same day, replaces on a different day, re-opens after dismiss', () => {
    const onRollupDelta = vi.fn()
    const { m, hello } = setup({ onRollupDelta })
    hello(H, [])
    m.handleFrame(frame({ type: 'rollup_delta', day: '2026-12-05', counts: { a: 2, b: 1 } }))
    m.handleFrame(frame({ type: 'rollup_delta', day: '2026-12-05', counts: { b: 4, c: 1 } }))
    expect(m.late).toEqual({ day: '2026-12-05', n: 8, names: ['a', 'b', 'c'] })
    m.dismissLate()
    expect(m.lateDismissed).toBe(true)
    m.handleFrame(frame({ type: 'rollup_delta', day: '2026-12-04', counts: { z: 1 } }))
    expect(m.late).toEqual({ day: '2026-12-04', n: 1, names: ['z'] })
    expect(m.lateDismissed).toBe(false)
    expect(onRollupDelta).toHaveBeenCalledTimes(3)
  })

  it('ignores unknown frame types and v other than 1; warns on error frames', () => {
    const warn = vi.fn()
    const m = new LiveStreamModel({ warn })
    const before = m.getVersion()
    m.handleFrame(frame({ type: 'future_thing' }))
    m.handleFrame({ v: 2, type: 'tick', channel: 'all:1s', t: 1, counts: { a: 1 } } as never)
    expect(m.getVersion()).toBe(before)
    m.handleFrame(frame({ type: 'error', code: 'bad_request', message: 'bad channel' }))
    expect(warn).toHaveBeenCalledOnce()
  })
})
