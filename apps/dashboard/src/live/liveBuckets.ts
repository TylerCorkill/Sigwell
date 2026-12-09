import { useEffect, useState } from 'react'

// Shared live maths (T29 §0, also used by T28). Neither page changes the other's functions; a
// ticket may only add exports.

/** Seconds of history kept (15 min plus one 10 s bucket of slack). */
const KEEP_SEC = 960

export interface ServerClock {
  setFromHello(serverTimeIso: string): void
  nowMs(): number
  nowSec(): number
  helloSec(): number | null
}

/** offsetMs = Date.parse(serverTime) - now(); nowMs = now() + offsetMs. */
export function createServerClock(now: () => number = () => Date.now()): ServerClock {
  let offsetMs = 0
  let hello: number | null = null
  return {
    setFromHello(serverTimeIso) {
      const t = Date.parse(serverTimeIso)
      if (!Number.isFinite(t)) return
      offsetMs = t - now()
      hello = Math.floor(t / 1000)
    },
    nowMs: () => now() + offsetMs,
    nowSec: () => Math.floor((now() + offsetMs) / 1000),
    helloSec: () => hello,
  }
}

/** The part of the clock the bucket classes need (hello boundary rule). */
export type HelloBoundary = Pick<ServerClock, 'helloSec'>

function sumCounts(counts: Record<string, number>): number {
  let n = 0
  for (const v of Object.values(counts)) if (Number.isFinite(v)) n += v
  return n
}

/**
 * Total events per 10 s bucket (all events). Hello boundary rule: seconds < H come only from the
 * backfill, seconds >= H only from ticks, so with a `boundary` ticks with `t < H` are ignored.
 */
export class Buckets10s {
  private readonly m = new Map<number, number>()
  constructor(private readonly boundary?: HelloBoundary) {}

  /** Clears, then sets each [bucketStartSec, count]. */
  replaceFromBackfill(buckets: [number, number][]): void {
    this.m.clear()
    for (const [start, count] of buckets) this.m.set(start, count)
  }

  addTick(t: number, counts: Record<string, number>): void {
    const h = this.boundary?.helloSec() ?? null
    if (h !== null && t < h) return
    const b = Math.floor(t / 10) * 10
    this.m.set(b, (this.m.get(b) ?? 0) + sumCounts(counts))
  }

  get(bucketStartSec: number): number {
    return this.m.get(bucketStartSec) ?? 0
  }

  prune(nowSec: number): void {
    for (const k of this.m.keys()) if (k < nowSec - KEEP_SEC) this.m.delete(k)
  }
}

/** Per-second counts from ticks, total and per event, kept for 960 s. */
export class PerSecond {
  private readonly totals = new Map<number, number>()
  private readonly per = new Map<number, Record<string, number>>()
  constructor(private readonly boundary?: HelloBoundary) {}

  addTick(t: number, counts: Record<string, number>): void {
    const h = this.boundary?.helloSec() ?? null
    if (h !== null && t < h) return
    const prev = this.per.get(t) ?? {}
    for (const [k, v] of Object.entries(counts)) {
      if (Number.isFinite(v)) prev[k] = (prev[k] ?? 0) + v
    }
    this.per.set(t, prev)
    this.totals.set(t, sumCounts(prev))
  }

  total(sec: number): number {
    return this.totals.get(sec) ?? 0
  }

  byEvent(sec: number): Record<string, number> {
    return this.per.get(sec) ?? {}
  }

  prune(nowSec: number): void {
    for (const k of this.totals.keys()) {
      if (k < nowSec - KEEP_SEC) {
        this.totals.delete(k)
        this.per.delete(k)
      }
    }
  }
}

/** Re-renders the caller every `intervalMs`; returns Date.now(). Sends nothing. */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(id)
  }, [intervalMs])
  return now
}
