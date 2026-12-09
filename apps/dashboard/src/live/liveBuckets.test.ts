import { describe, expect, it } from 'vitest'
import { Buckets10s, PerSecond, createServerClock } from './liveBuckets'

describe('createServerClock', () => {
  it('applies the offset between the hello serverTime and the local clock', () => {
    let local = 1_000_000
    const clock = createServerClock(() => local)
    expect(clock.helloSec()).toBeNull()
    expect(clock.nowMs()).toBe(1_000_000) // no offset before hello
    // server is 5.5 s ahead of the local clock
    clock.setFromHello(new Date(1_005_500).toISOString())
    expect(clock.nowMs()).toBe(1_005_500)
    expect(clock.helloSec()).toBe(1005)
    local += 2_000
    expect(clock.nowMs()).toBe(1_007_500)
    expect(clock.nowSec()).toBe(1007)
  })

  it('moves helloSec to the latest hello and ignores an invalid serverTime', () => {
    const clock = createServerClock(() => 0)
    clock.setFromHello('2026-12-08T15:04:03.002Z')
    const first = clock.helloSec()
    clock.setFromHello('garbage')
    expect(clock.helloSec()).toBe(first)
    clock.setFromHello('2026-12-08T15:04:13.999Z')
    expect(clock.helloSec()).toBe(first! + 10)
  })
})

describe('Buckets10s', () => {
  it('replaces on hello, missing is 0', () => {
    const b = new Buckets10s()
    b.replaceFromBackfill([
      [100, 5],
      [110, 7],
    ])
    expect(b.get(100)).toBe(5)
    expect(b.get(120)).toBe(0)
    b.replaceFromBackfill([[120, 1]])
    expect(b.get(100)).toBe(0)
    expect(b.get(120)).toBe(1)
  })

  it('adds the sum of a tick to its bucket and ignores ticks before the hello second', () => {
    const clock = createServerClock(() => 0)
    clock.setFromHello(new Date(105_000).toISOString()) // H = 105
    const b = new Buckets10s(clock)
    b.replaceFromBackfill([[100, 40]])
    b.addTick(104, { a: 3 }) // < H: ignored
    expect(b.get(100)).toBe(40)
    b.addTick(105, { a: 1, b: 2 })
    b.addTick(112, { a: 4 })
    expect(b.get(100)).toBe(43)
    expect(b.get(110)).toBe(4)
  })

  it('prunes buckets older than nowSec - 960', () => {
    const b = new Buckets10s()
    b.replaceFromBackfill([
      [1000, 1],
      [1040, 2],
    ])
    b.prune(2000) // cutoff 1040
    expect(b.get(1000)).toBe(0)
    expect(b.get(1040)).toBe(2)
  })
})

describe('PerSecond', () => {
  it('keeps totals and per-event counts, missing is 0 / {}', () => {
    const p = new PerSecond()
    p.addTick(50, { a: 2, b: 1 })
    expect(p.total(50)).toBe(3)
    expect(p.byEvent(50)).toEqual({ a: 2, b: 1 })
    expect(p.total(51)).toBe(0)
    expect(p.byEvent(51)).toEqual({})
  })

  it('ignores ticks before H and prunes after 960 s', () => {
    const clock = createServerClock(() => 0)
    clock.setFromHello(new Date(100_000).toISOString())
    const p = new PerSecond(clock)
    p.addTick(99, { a: 1 })
    expect(p.total(99)).toBe(0)
    p.addTick(100, { a: 1 })
    p.addTick(1200, { a: 1 })
    p.prune(1200) // cutoff 240
    expect(p.total(100)).toBe(0)
    expect(p.total(1200)).toBe(1)
  })
})
