import { describe, expect, it } from 'vitest'
import type { LiveIngestEvent } from '@analytics/spec'
import type { IngestDelta } from '../src/live/live-do'
import {
  applySubscribe,
  applyUnsubscribe,
  parseClientFrame,
  CHANNEL_RE,
} from '../src/live/protocol'
import {
  backfillCutoff,
  dropUnsubscribed,
  flushChannel,
  isDue,
  mergeIntoChannel,
  newPushState,
  parseChannel,
  rollupDeltaFrames,
  toLiveEvent,
} from '../src/live/push'

const RECEIVED = 1796742190000

function ev(i: number, over: Partial<LiveIngestEvent> = {}): LiveIngestEvent {
  return {
    messageId: `m${i}`,
    event: 'a',
    ts: RECEIVED - 1000,
    country: 'US',
    weight: 1,
    who: 'anon:abcd1234',
    ...over,
  }
}

function delta(over: Partial<IngestDelta> = {}): IngestDelta {
  return {
    receivedAt: RECEIVED,
    day: '2026-12-08',
    seconds: new Map(),
    events: [],
    lateDays: new Map(),
    tenSeconds: new Map(),
    ...over,
  }
}

const m = (o: Record<string, number>) => new Map(Object.entries(o))

describe('protocol', () => {
  it('channel regex', () => {
    for (const c of ['all:1s', 'all:10s', 'stream', 'event:signed_up:1s', 'event:x y:10s']) {
      expect(CHANNEL_RE.test(c)).toBe(true)
    }
    for (const c of ['foo', 'event:a:b:1s', 'all:5s', 'event::1s', 'stream:1s']) {
      expect(CHANNEL_RE.test(c)).toBe(false)
    }
  })

  it('parseClientFrame', () => {
    const bad = (message: string) => ({ kind: 'error', code: 'bad_request', message })
    expect(parseClientFrame(new ArrayBuffer(2))).toEqual(bad('binary frames not supported'))
    expect(parseClientFrame('x'.repeat(5000))).toEqual(bad('invalid frame'))
    expect(parseClientFrame('nope')).toEqual(bad('invalid frame'))
    expect(parseClientFrame('[1]')).toEqual(bad('invalid frame'))
    expect(parseClientFrame('null')).toEqual(bad('invalid frame'))
    expect(parseClientFrame('{"v":2,"type":"ping"}')).toMatchObject({ code: 'unsupported_version' })
    expect(parseClientFrame('{"v":1,"type":"zzz"}')).toEqual({ kind: 'ignore' })
    expect(parseClientFrame('{"v":1,"type":"ping"}')).toEqual({ kind: 'ping' })
    const need = bad('channels must be a non-empty array of strings')
    for (const f of [
      '{"v":1,"type":"subscribe"}',
      '{"v":1,"type":"subscribe","channels":[]}',
      '{"v":1,"type":"subscribe","channels":"all:1s"}',
      '{"v":1,"type":"unsubscribe","channels":[1]}',
    ]) {
      expect(parseClientFrame(f)).toEqual(need)
    }
    expect(
      parseClientFrame('{"v":1,"type":"subscribe","channels":["all:1s","all:1s","stream"]}'),
    ).toEqual({ kind: 'subscribe', channels: ['all:1s', 'stream'] })
  })

  it('byte length, not char length, bounds the frame', () => {
    const s = JSON.stringify({ v: 1, type: 'x', pad: 'é'.repeat(2100) }) // 2100 chars, ~4200 bytes
    expect(s.length).toBeLessThan(4096)
    expect(parseClientFrame(s)).toMatchObject({ kind: 'error' })
  })

  it('applySubscribe validates and caps at 50', () => {
    expect(applySubscribe(['all:1s'], ['stream'])).toEqual({ channels: ['all:1s', 'stream'] })
    expect(applySubscribe([], ['all:1s', 'event:a:b:1s'])).toEqual({
      error: 'invalid channel event:a:b:1s',
    })
    const fifty = Array.from({ length: 50 }, (_, i) => `event:e${i}:1s`)
    expect(applySubscribe([], fifty)).toHaveProperty('channels')
    expect(applySubscribe(fifty, ['stream'])).toEqual({ error: 'too many channels' })
    expect(applySubscribe(fifty, [fifty[0]!])).toHaveProperty('channels')
    expect(applyUnsubscribe(['a', 'b'], ['b', 'zz'])).toEqual(['a'])
  })
})

describe('push', () => {
  it('parseChannel', () => {
    expect(parseChannel('all:10s')).toEqual({ kind: 'all', res: '10s' })
    expect(parseChannel('event:x:1s')).toEqual({ kind: 'event', name: 'x', res: '1s' })
    expect(parseChannel('stream')).toEqual({ kind: 'stream' })
    expect(parseChannel('nope')).toBeNull()
  })

  it('tick frames are increments, ascending t, event channel filters', () => {
    const st = newPushState()
    const d = delta({
      seconds: new Map([
        [11, m({ a: 1, b: 2.5 })],
        [10, m({ a: 1 })],
      ]),
    })
    mergeIntoChannel(st, 'all:1s', d)
    mergeIntoChannel(st, 'event:b:1s', d)
    mergeIntoChannel(st, 'event:zzz:1s', d)
    expect(st.pending.has('event:zzz:1s')).toBe(false)
    expect(flushChannel(st, 'all:1s', 5000).map((f) => JSON.parse(f))).toEqual([
      { v: 1, type: 'tick', channel: 'all:1s', t: 10, counts: { a: 1 } },
      { v: 1, type: 'tick', channel: 'all:1s', t: 11, counts: { a: 1, b: 2.5 } },
    ])
    expect(flushChannel(st, 'event:b:1s', 5000).map((f) => JSON.parse(f))).toEqual([
      { v: 1, type: 'tick', channel: 'event:b:1s', t: 11, counts: { b: 2.5 } },
    ])
  })

  it('10s channels read tenSeconds, not seconds', () => {
    const st = newPushState()
    mergeIntoChannel(
      st,
      'all:10s',
      delta({ seconds: new Map([[1, m({ a: 1 })]]), tenSeconds: new Map([[10, m({ a: 3 })]]) }),
    )
    expect(flushChannel(st, 'all:10s', 1).map((f) => JSON.parse(f))).toEqual([
      { v: 1, type: 'tick', channel: 'all:10s', t: 10, counts: { a: 3 } },
    ])
  })

  it('merging twice adds counts for the same t', () => {
    const st = newPushState()
    mergeIntoChannel(st, 'all:1s', delta({ seconds: new Map([[7, m({ a: 1 })]]) }))
    mergeIntoChannel(st, 'all:1s', delta({ seconds: new Map([[7, m({ a: 2 })]]) }))
    expect(JSON.parse(flushChannel(st, 'all:1s', 1)[0]!).counts).toEqual({ a: 3 })
  })

  it('throttle: lastFlush only set when frames were sent; due after 1000 ms', () => {
    const st = newPushState()
    mergeIntoChannel(st, 'event:q:1s', delta({ seconds: new Map([[1, m({ a: 1 })]]) }))
    expect(st.pending.size).toBe(0)
    expect(flushChannel(st, 'event:q:1s', 100)).toEqual([])
    expect(st.lastFlush.size).toBe(0)
    mergeIntoChannel(st, 'all:1s', delta({ seconds: new Map([[1, m({ a: 1 })]]) }))
    expect(isDue(st, 'all:1s', 1000)).toBe(true)
    flushChannel(st, 'all:1s', 1000)
    expect(isDue(st, 'all:1s', 1999)).toBe(false)
    expect(isDue(st, 'all:1s', 2000)).toBe(true)
  })

  it('stream caps at 100 events and counts dropped', () => {
    const st = newPushState()
    mergeIntoChannel(st, 'stream', delta({ events: Array.from({ length: 150 }, (_, i) => ev(i)) }))
    const [f] = flushChannel(st, 'stream', 1)
    const j = JSON.parse(f!)
    expect(j.events).toHaveLength(100)
    expect(j.dropped).toBe(50)
    expect(j.channel).toBe('stream')
  })

  it('toLiveEvent clamps timestamp to receivedAt + 1 h and omits undefined os/path', () => {
    const e = toLiveEvent(ev(1, { ts: RECEIVED + 99_999_999 }), RECEIVED)
    expect(e.timestamp).toBe(new Date(RECEIVED + 3_600_000).toISOString())
    expect(e.receivedAt).toBe(new Date(RECEIVED).toISOString())
    expect('os' in e).toBe(false)
    expect('path' in e).toBe(false)
    expect(toLiveEvent(ev(2, { os: 'macOS', path: '/x' }), RECEIVED)).toMatchObject({
      os: 'macOS',
      path: '/x',
    })
  })

  it('dropUnsubscribed removes pending and lastFlush of unsubscribed channels', () => {
    const st = newPushState()
    st.pending.set('a', { ticks: new Map(), events: [], dropped: 0 })
    st.pending.set('b', { ticks: new Map(), events: [], dropped: 0 })
    st.lastFlush.set('a', 1)
    st.lastFlush.set('b', 1)
    dropUnsubscribed(st, new Set(['b']))
    expect([...st.pending.keys()]).toEqual(['b'])
    expect([...st.lastFlush.keys()]).toEqual(['b'])
  })

  it('rollupDeltaFrames and backfillCutoff', () => {
    const d = delta({ lateDays: new Map([['2026-12-05', m({ $screen: 1 })]]) })
    expect(rollupDeltaFrames(d).map((f) => JSON.parse(f))).toEqual([
      { v: 1, type: 'rollup_delta', day: '2026-12-05', counts: { $screen: 1 } },
    ])
    expect(backfillCutoff(1796742190000)).toBe(1796741290)
    expect(backfillCutoff(1796742199999)).toBe(1796741290)
  })
})
