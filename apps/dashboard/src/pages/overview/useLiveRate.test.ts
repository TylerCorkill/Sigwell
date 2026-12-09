import { describe, expect, it, vi } from 'vitest'
import type { LiveServerMessage } from '@analytics/spec'
import { LiveRateModel } from './useLiveRate'

const frame = (f: Record<string, unknown>) => ({ v: 1, ...f }) as unknown as LiveServerMessage
const helloFrame = (serverMs: number, buckets: [number, number][] = []) =>
  frame({
    type: 'hello',
    projectId: 'prj_a',
    serverTime: new Date(serverMs).toISOString(),
    backfill: { channel: 'all:10s', buckets },
  })
const tick = (t: number, counts: Record<string, number>) =>
  frame({ type: 'tick', channel: 'all:1s', t, counts })

// Local clock 1_000_000_000 ms (a multiple of 10 s), settable.
function make(startMs = 1_000_000_000) {
  let local = startMs
  const model = new LiveRateModel(() => local)
  return { model, advance: (ms: number) => (local += ms), set: (ms: number) => (local = ms) }
}

describe('LiveRateModel', () => {
  it('seeds from the backfill: missing buckets are 0; value = newest complete bucket / 10', () => {
    const { model } = make()
    // hello at 1_000_005 s: the newest complete bucket is 999_990
    model.handleFrame(
      helloFrame(1_000_000_000 + 5_500, [
        [999_990, 40], // newest complete bucket B for nowSec 1_000_005 is 999_990
        [999_090, 20], // B - 900
        [999_900, 10],
      ]),
    )
    const now = model.clock.nowSec()
    expect(now).toBe(1_000_005)
    expect(model.newestBucket(now)).toBe(1_000_000 - 10)
    expect(model.rate(now)).toBe(4)
    expect(model.delta(now)).toMatchObject({ kind: 'pct', up: true, pct: 100 }) // 40 vs 20
    const spark = model.spark(now)
    expect(spark).toHaveLength(90)
    expect(spark[89]).toBe(4)
    expect(spark[0]).toBe(0) // B - 890 is a gap; B - 900 is only the comparison bucket
  })

  it('gaps in the backfill are zeros in the sparkline', () => {
    const { model } = make()
    model.handleFrame(helloFrame(1_000_000_000, [[999_990, 30]]))
    const spark = model.spark(model.clock.nowSec())
    expect(spark.filter((v) => v === 0)).toHaveLength(89)
    expect(spark[89]).toBe(3)
  })

  it('a second hello replaces the buckets instead of adding to them', () => {
    const { model } = make()
    model.handleFrame(helloFrame(1_000_000_000, [[999_990, 30]]))
    model.handleFrame(helloFrame(1_000_000_000 + 1_000, [[999_990, 30]]))
    expect(model.buckets.get(999_990)).toBe(30)
    model.handleFrame(helloFrame(1_000_000_000 + 2_000, [[999_980, 5]]))
    expect(model.buckets.get(999_990)).toBe(0)
    expect(model.buckets.get(999_980)).toBe(5)
  })

  it('does not process a replayed hello twice (same serverTime)', () => {
    const { model } = make()
    const h = helloFrame(1_000_000_000 + 500, [[999_990, 10]])
    model.handleFrame(h)
    model.handleFrame(tick(1_000_000, { a: 5 }))
    model.handleFrame(h)
    expect(model.buckets.get(1_000_000)).toBe(5) // not wiped by the replay
  })

  it('puts ticks in the right 10 s bucket and ignores ticks before hello and before H', () => {
    const { model } = make()
    model.handleFrame(tick(1_000_001, { a: 9 })) // before any hello
    expect(model.buckets.get(1_000_000)).toBe(0)
    model.handleFrame(helloFrame(1_000_000_000 + 3_000, [[999_990, 7]])) // H = 1_000_003
    model.handleFrame(tick(1_000_002, { a: 9 })) // t < H
    model.handleFrame(tick(1_000_003, { a: 1, b: 2 }))
    model.handleFrame(tick(1_000_009, { a: 4 }))
    model.handleFrame(tick(1_000_010, { a: 8 }))
    expect(model.buckets.get(1_000_000)).toBe(7)
    expect(model.buckets.get(1_000_010)).toBe(8)
    expect(model.buckets.get(999_990)).toBe(7)
  })

  it('uses the newest COMPLETE bucket and decays to 0 within 20 s of the last tick', () => {
    const { model, advance } = make()
    model.handleFrame(helloFrame(1_000_000_000, []))
    for (let s = 1_000_000; s < 1_000_010; s++) model.handleFrame(tick(s, { a: 5 })) // 50 in bucket 1_000_000
    // still inside bucket 1_000_000 (nowSec 1_000_000): newest complete is 999_990 -> 0
    expect(model.rate(model.clock.nowSec())).toBe(0)
    advance(10_000) // nowSec 1_000_010
    expect(model.rate(model.clock.nowSec())).toBe(5)
    advance(10_000) // nowSec 1_000_020: newest complete is 1_000_010 (empty)
    expect(model.rate(model.clock.nowSec())).toBe(0)
  })

  it('applies the server clock offset: the bucket is picked by the server second, not the local one', () => {
    const { model } = make()
    model.handleFrame(helloFrame(1_000_000_000 + 25_000, [[1_000_010, 100]]))
    // nowSec 1_000_025 -> newest complete bucket is 1_000_010
    expect(model.newestBucket(model.clock.nowSec())).toBe(1_000_010)
    expect(model.rate(model.clock.nowSec())).toBe(10)
  })

  it('last 60 s: ticks plus prorated backfill, no upper bound for a tick ahead of the clock', () => {
    const { model } = make()
    // H = 1_000_005; the backfill bucket 1_000_000 covers 5 s before H (60 events -> 12/s)
    model.handleFrame(helloFrame(1_000_000_000 + 5_000, [[1_000_000, 60]]))
    const now = model.clock.nowSec()
    expect(model.last60(now)).toBe(60)
    model.handleFrame(tick(1_000_005, { a: 3 }))
    expect(model.last60(now)).toBe(63)
    model.handleFrame(tick(1_000_007, { a: 2 })) // the clock is still at 1_000_005
    expect(model.last60(now)).toBe(65)
  })

  it('tile state: connecting -> connected -> disconnected -> connected again only after a new hello', () => {
    const { model } = make()
    expect(model.tileState()).toBe('connecting')
    model.setStatus('connecting')
    expect(model.tileState()).toBe('connecting')
    model.setStatus('open')
    expect(model.tileState()).toBe('connecting') // open, but no hello yet
    model.handleFrame(helloFrame(1_000_000_000))
    expect(model.tileState()).toBe('connected')
    model.setStatus('reconnecting')
    expect(model.tileState()).toBe('disconnected')
    model.setStatus('open')
    expect(model.tileState()).toBe('disconnected') // open again, hello not yet
    model.handleFrame(helloFrame(1_000_000_000 + 4_000))
    expect(model.tileState()).toBe('connected')
    model.setStatus('forbidden')
    expect(model.tileState()).toBe('disconnected')
  })

  it('forbidden before any hello is disconnected, not connecting', () => {
    const { model } = make()
    model.setStatus('forbidden')
    expect(model.tileState()).toBe('disconnected')
  })

  it('keeps the last value while the socket is down', () => {
    const { model, advance } = make()
    model.setStatus('open')
    model.handleFrame(helloFrame(1_000_000_000, [[999_990, 30]]))
    expect(model.rate(model.evalSec(model.clock.nowSec()))).toBe(3)
    model.setStatus('offline')
    advance(120_000)
    expect(model.rate(model.evalSec(model.clock.nowSec()))).toBe(3)
    model.setStatus('open')
    expect(model.rate(model.evalSec(model.clock.nowSec()))).toBe(0)
  })

  it('notifies subscribers and ignores unknown frames and frames without v:1', () => {
    const { model } = make()
    const cb = vi.fn()
    model.subscribe(cb)
    model.handleFrame(frame({ type: 'future_thing' }))
    model.handleFrame({ type: 'hello', serverTime: new Date().toISOString() } as never)
    expect(cb).not.toHaveBeenCalled()
    model.handleFrame(helloFrame(1_000_000_000))
    expect(cb).toHaveBeenCalledTimes(1)
  })
})
