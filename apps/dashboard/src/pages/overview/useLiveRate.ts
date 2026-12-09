import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { LiveServerMessage } from '@analytics/spec'
import type { LiveState, LiveStatus } from '../../live/LiveClient'
import { useLiveFrames, useLiveStatus } from '../../live/LiveProvider'
import { Buckets10s, PerSecond, createServerClock, type ServerClock } from '../../live/liveBuckets'
import { deltaView, type DeltaView } from './periods'

/** Seconds between the newest complete bucket and the one it is compared with (15 min). */
export const COMPARE_SEC = 900
/** 90 buckets of 10 s = 15 minutes. */
export const SPARK_BUCKETS = 90

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

function numRecord(v: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (!isRec(v)) return out
  for (const [k, n] of Object.entries(v))
    if (typeof n === 'number' && Number.isFinite(n)) out[k] = n
  return out
}

export type LiveTileState = 'connecting' | 'connected' | 'disconnected'

/**
 * Live numbers of the Overview (T28 §3.1) outside React: one server clock, one `Buckets10s`, one
 * `PerSecond`. Components read it through `useLiveRate` (a version counter drives re-renders) and
 * the getters below, which take the server-corrected `nowSec`. Silent seconds send no tick, so every
 * value is computed from the maps against `nowSec` and decays to 0 by itself.
 */
export class LiveRateModel {
  readonly clock: ServerClock
  readonly buckets: Buckets10s
  readonly perSecond: PerSecond
  hasHello = false
  /** A hello has arrived since the status last left `open`. */
  private helloSinceOpen = false
  private status: LiveStatus | null = null
  private lastHelloTime: string | null = null
  private maxTickSec = 0
  private frozenSec: number | null = null
  /** The latest hello's buckets only: the bucket holding H also collects ticks (proration, §3.1). */
  private backfill = new Map<number, number>()
  private version = 0
  private readonly listeners = new Set<() => void>()

  constructor(now: () => number = () => Date.now()) {
    this.clock = createServerClock(now)
    this.buckets = new Buckets10s(this.clock)
    this.perSecond = new PerSecond(this.clock)
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }
  getVersion = (): number => this.version
  private changed(): void {
    this.version++
    for (const l of [...this.listeners]) l()
  }

  setStatus(status: LiveStatus): void {
    if (status === this.status) return
    const wasOpen = this.status === 'open'
    this.status = status
    if (status !== 'open') this.helloSinceOpen = false
    // "Keep the last value" while the socket is down: freeze the evaluation second.
    if (wasOpen && status !== 'open') this.frozenSec = this.clock.nowSec()
    if (status === 'open') this.frozenSec = null
    this.changed()
  }

  /** The second every value is computed at: `nowSec`, or the moment the socket left `open`. */
  evalSec(nowSec: number): number {
    return this.frozenSec ?? nowSec
  }

  handleFrame(f: LiveServerMessage): void {
    const frame = f as unknown as Rec
    if (frame.v !== 1) return
    if (frame.type === 'hello') this.onHello(frame)
    else if (frame.type === 'tick') this.onTick(frame)
    // every other type (including unknown ones) is ignored here
  }

  private onHello(f: Rec): void {
    if (typeof f.serverTime !== 'string' || !Number.isFinite(Date.parse(f.serverTime))) return
    // LiveClient replays its last hello to new subscribers; the same frame twice would skew the offset.
    if (f.serverTime === this.lastHelloTime) return
    this.lastHelloTime = f.serverTime
    this.clock.setFromHello(f.serverTime)
    const bf = isRec(f.backfill) ? f.backfill.buckets : null
    const pairs: [number, number][] = []
    if (Array.isArray(bf)) {
      for (const b of bf) {
        if (Array.isArray(b) && typeof b[0] === 'number' && typeof b[1] === 'number') {
          pairs.push([b[0], b[1]])
        }
      }
    }
    this.buckets.replaceFromBackfill(pairs)
    this.backfill = new Map(pairs)
    this.perSecond.prune(Number.MAX_SAFE_INTEGER) // a new hello rebuilds from the backfill
    this.maxTickSec = 0
    this.hasHello = true
    this.helloSinceOpen = true
    this.changed()
  }

  private onTick(f: Rec): void {
    if (!this.hasHello) return // ticks before the first hello are ignored
    if (f.channel !== 'all:1s' || typeof f.t !== 'number' || !Number.isFinite(f.t)) return
    const counts = numRecord(f.counts)
    this.buckets.addTick(f.t, counts)
    this.perSecond.addTick(f.t, counts)
    const h = this.clock.helloSec()
    if (h === null || f.t >= h) this.maxTickSec = Math.max(this.maxTickSec, f.t)
    const nowSec = this.clock.nowSec()
    this.buckets.prune(nowSec)
    this.perSecond.prune(nowSec)
    this.changed()
  }

  /** `data-state` of the tile (T32 contract). */
  tileState(): LiveTileState {
    if (this.status === 'forbidden') return 'disconnected'
    if (!this.hasHello) return 'connecting'
    return this.status === 'open' && this.helloSinceOpen ? 'connected' : 'disconnected'
  }

  /** Start of the newest complete 10 s bucket. */
  newestBucket(nowSec: number): number {
    return Math.floor(nowSec / 10) * 10 - 10
  }

  /** Events per second in the newest complete bucket. */
  rate(nowSec: number): number {
    return this.buckets.get(this.newestBucket(nowSec)) / 10
  }

  /** Delta of the newest complete bucket against the one 900 s earlier; none before the first hello. */
  delta(nowSec: number): DeltaView {
    if (!this.hasHello) return { kind: 'none' }
    const b = this.newestBucket(nowSec)
    return deltaView(this.buckets.get(b), this.buckets.get(b - COMPARE_SEC))
  }

  /** The 90 buckets `B-890 .. B` in events per second (missing buckets are 0). */
  spark(nowSec: number): number[] {
    const b = this.newestBucket(nowSec)
    const out: number[] = []
    for (let i = SPARK_BUCKETS - 1; i >= 0; i--) out.push(this.buckets.get(b - i * 10) / 10)
    return out
  }

  /** Events in second `s`: ticks from the hello second on, prorated backfill before it. */
  secondCount(s: number): number {
    const h = this.clock.helloSec()
    if (h === null) return 0
    if (s >= h) return this.perSecond.total(s)
    const start = Math.floor(s / 10) * 10
    const secondsBeforeH = Math.min(h, start + 10) - start
    return secondsBeforeH > 0 ? (this.backfill.get(start) ?? 0) / secondsBeforeH : 0
  }

  /** Seconds `N-59 ..` with no upper bound: a tick for a second the clock has not reached counts. */
  last60(nowSec: number): number {
    let n = 0
    const end = Math.max(nowSec, this.maxTickSec)
    for (let s = nowSec - 59; s <= end; s++) n += this.secondCount(s)
    return Math.round(n)
  }
}

export interface LiveRate {
  model: LiveRateModel
  live: LiveState
}

/** One model per page mount; subscribes to `all:1s` (the `hello` goes to every subscriber). */
export function useLiveRate(): LiveRate {
  const [model] = useState(() => new LiveRateModel())
  const live = useLiveStatus()
  useLiveFrames(
    ['all:1s'],
    useCallback((f: LiveServerMessage) => model.handleFrame(f), [model]),
  )
  useEffect(() => {
    model.setStatus(live.status)
  }, [model, live.status])
  useSyncExternalStore(model.subscribe, model.getVersion)
  return { model, live }
}
