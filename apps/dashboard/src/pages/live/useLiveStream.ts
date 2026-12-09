import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { LiveEvent, LiveServerMessage } from '@analytics/spec'
import { useLiveFrames, useLiveStatus } from '../../live/LiveProvider'
import type { LiveState, LiveStatus } from '../../live/LiveClient'
import { Buckets10s, PerSecond, createServerClock, type ServerClock } from '../../live/liveBuckets'

export const MAX_ROWS = 200
export const MAX_BUFFER = 1000
export const WINDOW_SEC = 900
export const BAR_COUNT = 90
export const SPARK_POINTS = 30
export const MAX_TILES = 16
/** Socket not `open` for longer than this resets the per-event coverage (§4). */
export const GAP_RESET_MS = 60_000

export interface Bar {
  start: number
  count: number
  /** Drawn in the "live ticks" colour (bucket starts at or after the latest hello second). */
  live: boolean
}
export interface Peak {
  count: number
  perSec: number
  start: number
}
export interface EventStat {
  name: string
  count: number
  spark: number[]
}
export interface LateNotice {
  day: string
  n: number
  names: string[]
}

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

function numRecord(v: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (!isRec(v)) return out
  for (const [k, n] of Object.entries(v))
    if (typeof n === 'number' && Number.isFinite(n)) out[k] = n
  return out
}

function isLiveEvent(v: unknown): v is LiveEvent {
  return (
    isRec(v) &&
    typeof v.messageId === 'string' &&
    typeof v.event === 'string' &&
    typeof v.timestamp === 'string' &&
    typeof v.receivedAt === 'string' &&
    typeof v.who === 'string'
  )
}

export interface LiveStreamOptions {
  /** Raw client clock; tests inject a fake. */
  now?: () => number
  /** Called for every `rollup_delta` frame (the hook invalidates the project's queries). */
  onRollupDelta?: (f: { day: string; counts: Record<string, number> }) => void
  warn?: (...args: unknown[]) => void
}

/**
 * All live-page state outside React (T29 §0-§7). One instance per page mount. Components read it
 * through `useLiveStream` (a version counter drives re-renders) and the derived getters below,
 * which take the server-corrected `nowSec`.
 */
export class LiveStreamModel {
  readonly clock: ServerClock
  readonly buckets: Buckets10s
  readonly perSecond: PerSecond
  private readonly now: () => number
  private readonly opts: LiveStreamOptions

  hasHello = false
  coverageStart: number | null = null
  private lastHelloTime: string | null = null
  private backfill = new Map<number, number>() // latest hello's buckets only (ticks never land here)
  private lastStatus: LiveStatus | null = null
  private leftOpenAt: number | null = null

  rows: LiveEvent[] = [] // newest first, max 200
  private ids = new Set<string>() // messageIds in rows + buffer
  paused = false
  buffer: LiveEvent[] = [] // newest first (same order as rows), max 1000
  private bufferDropped = 0
  skippedWhilePaused = 0
  serverSkipped = 0
  late: LateNotice | null = null
  lateDismissed = false
  private names = new Set<string>()

  private version = 0
  private readonly listeners = new Set<() => void>()

  constructor(opts: LiveStreamOptions = {}) {
    this.opts = opts
    this.now = opts.now ?? (() => Date.now())
    this.clock = createServerClock(this.now)
    this.buckets = new Buckets10s(this.clock)
    this.perSecond = new PerSecond(this.clock)
  }

  // ---- store plumbing ---------------------------------------------------------------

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

  // ---- inputs -----------------------------------------------------------------------

  /** Called whenever `useLiveStatus().status` changes. */
  setStatus(status: LiveStatus): void {
    if (status === this.lastStatus) return
    if (this.lastStatus === 'open' && status !== 'open' && this.leftOpenAt === null) {
      this.leftOpenAt = this.now()
    }
    this.lastStatus = status
    this.changed() // the pill depends on it
  }

  handleFrame(f: LiveServerMessage): void {
    const frame = f as unknown as Rec
    if (frame.v !== 1) return
    switch (frame.type) {
      case 'hello':
        this.onHello(frame)
        break
      case 'tick':
        this.onTick(frame)
        break
      case 'events':
        this.onEvents(frame)
        break
      case 'rollup_delta':
        this.onRollupDelta(frame)
        break
      case 'error':
        if (!frame.close) this.opts.warn?.('[live] error frame', frame.code, frame.message)
        break
      default:
        break // unknown types are ignored
    }
  }

  private onHello(f: Rec): void {
    if (typeof f.serverTime !== 'string' || !Number.isFinite(Date.parse(f.serverTime))) return
    // LiveClient replays its last hello to new subscribers (React StrictMode re-subscribes):
    // processing the same frame twice would skew the clock offset.
    if (f.serverTime === this.lastHelloTime) return
    this.lastHelloTime = f.serverTime
    this.clock.setFromHello(f.serverTime)
    const h = this.clock.helloSec()!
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
    if (this.coverageStart === null) {
      this.coverageStart = h
    } else if (this.leftOpenAt !== null && this.now() - this.leftOpenAt > GAP_RESET_MS) {
      this.coverageStart = h
    }
    this.leftOpenAt = null
    this.hasHello = true
    this.changed()
  }

  private onTick(f: Rec): void {
    if (f.channel !== 'all:1s' || typeof f.t !== 'number' || !Number.isFinite(f.t)) return
    const counts = numRecord(f.counts)
    this.buckets.addTick(f.t, counts)
    this.perSecond.addTick(f.t, counts)
    for (const name of Object.keys(counts)) this.names.add(name)
    const nowSec = this.clock.nowSec()
    this.buckets.prune(nowSec)
    this.perSecond.prune(nowSec)
    this.changed()
  }

  private onEvents(f: Rec): void {
    if (typeof f.dropped === 'number' && f.dropped > 0) this.serverSkipped += f.dropped
    const incoming: LiveEvent[] = []
    if (Array.isArray(f.events)) {
      for (const e of f.events) {
        if (!isLiveEvent(e) || this.ids.has(e.messageId)) continue
        this.ids.add(e.messageId)
        incoming.push(e)
      }
    }
    incoming.sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt))
    for (const e of incoming) this.names.add(e.event)
    if (this.paused) {
      this.buffer = incoming.concat(this.buffer)
      if (this.buffer.length > MAX_BUFFER) {
        const dropped = this.buffer.splice(MAX_BUFFER)
        for (const d of dropped) this.ids.delete(d.messageId)
        this.bufferDropped += dropped.length
      }
    } else if (incoming.length) {
      this.rows = this.prependRows(incoming)
    }
    this.changed()
  }

  private prependRows(incoming: LiveEvent[]): LiveEvent[] {
    const next = incoming.concat(this.rows)
    if (next.length > MAX_ROWS) {
      for (const d of next.slice(MAX_ROWS)) this.ids.delete(d.messageId)
      next.length = MAX_ROWS
    }
    return next
  }

  private onRollupDelta(f: Rec): void {
    if (typeof f.day !== 'string') return
    const counts = numRecord(f.counts)
    const n = Object.values(counts).reduce((a, b) => a + b, 0)
    const names = Object.keys(counts)
    if (this.late && this.late.day === f.day) {
      this.late = {
        day: f.day,
        n: this.late.n + n,
        names: [...new Set([...this.late.names, ...names])],
      }
    } else {
      this.late = { day: f.day, n, names }
    }
    this.lateDismissed = false
    this.opts.onRollupDelta?.({ day: f.day, counts })
    this.changed()
  }

  dismissLate(): void {
    this.lateDismissed = true
    this.changed()
  }

  pause(): void {
    if (this.paused) return
    this.paused = true
    this.bufferDropped = 0
    this.skippedWhilePaused = 0
    this.changed()
  }

  resume(): void {
    if (!this.paused) return
    this.paused = false
    this.rows = this.prependRows(this.buffer)
    this.buffer = []
    this.skippedWhilePaused = this.bufferDropped
    this.bufferDropped = 0
    this.changed()
  }

  // ---- derived values (all take the server-corrected `nowSec`) ----------------------

  /** Events in second `s`: ticks from the hello second on, prorated backfill before it (§3). */
  secondCount(s: number): number {
    const h = this.clock.helloSec()
    if (h === null) return 0
    if (s >= h) return this.perSecond.total(s)
    const start = Math.floor(s / 10) * 10
    const secondsBeforeH = Math.min(h, start + 10) - start
    // The backfill map, not Buckets10s: the bucket that contains H also holds ticks from H on.
    return secondsBeforeH > 0 ? (this.backfill.get(start) ?? 0) / secondsBeforeH : 0
  }

  /** Sum over the 60 complete seconds `nowSec-60 … nowSec-1` and the 60 before those. */
  counter(nowSec: number): { current: number; previous: number } {
    let current = 0
    let previous = 0
    for (let s = nowSec - 60; s < nowSec; s++) current += this.secondCount(s)
    for (let s = nowSec - 120; s < nowSec - 60; s++) previous += this.secondCount(s)
    return { current: Math.round(current), previous: Math.round(previous) }
  }

  /** The 90 complete 10 s buckets, oldest first; the bucket in progress is not included (§3). */
  bars(nowSec: number): { bars: Bar[]; max: number; peak: Peak | null } {
    const h = this.clock.helloSec()
    const newestStart = Math.floor(nowSec / 10) * 10 - 10
    const bars: Bar[] = []
    let max = 0
    let peak: Peak | null = null
    for (let i = 0; i < BAR_COUNT; i++) {
      const start = newestStart - (BAR_COUNT - 1 - i) * 10
      const count = this.buckets.get(start)
      bars.push({ start, count, live: h !== null && start >= h })
      if (count > max) max = count
      if (count > 0 && (peak === null || count >= peak.count)) {
        peak = { count, perSec: count / 10, start }
      }
    }
    return { bars, max, peak }
  }

  /** Per-event counts and 30-point sparklines over the sliding 900 s window (§4). */
  eventStats(nowSec: number): Map<string, EventStat> {
    const out = new Map<string, EventStat>()
    const cov = this.coverageStart
    if (cov === null) return out
    const from = nowSec - WINDOW_SEC
    const per = WINDOW_SEC / SPARK_POINTS
    for (let s = Math.max(from, cov); s < nowSec; s++) {
      const by = this.perSecond.byEvent(s)
      const idx = Math.min(SPARK_POINTS - 1, Math.floor((s - from) / per))
      for (const [name, n] of Object.entries(by)) {
        let st = out.get(name)
        if (!st) {
          st = { name, count: 0, spark: new Array<number>(SPARK_POINTS).fill(0) }
          out.set(name, st)
        }
        st.count += n
        st.spark[idx]! += n
      }
    }
    return out
  }

  /** "since HH:MM:SS" caption seconds, or null once the window is full ("15 min"). */
  sinceSec(nowSec: number): number | null {
    const cov = this.coverageStart
    return cov !== null && nowSec - cov < WINDOW_SEC ? cov : null
  }

  /** Chip order: union of the project's known names and live names, 15-min count desc, then name. */
  chipNames(known: readonly string[], nowSec: number): string[] {
    const stats = this.eventStats(nowSec)
    const all = new Set<string>([...known, ...this.names])
    return [...all].sort(
      (a, b) => (stats.get(b)?.count ?? 0) - (stats.get(a)?.count ?? 0) || a.localeCompare(b),
    )
  }

  get bufferedCount(): number {
    return this.buffer.length
  }
}

/** Page-level hook: one model, one subscription (`all:1s` + `stream`), status wiring, query invalidation. */
export function useLiveStream(projectId: string): { model: LiveStreamModel; live: LiveState } {
  const queryClient = useQueryClient()
  const [model] = useState(
    () =>
      new LiveStreamModel({
        onRollupDelta: () => {
          // Insights/Overview refetch the changed daily numbers next time they are shown.
          void queryClient.invalidateQueries({ queryKey: ['query', projectId] })
        },
        warn: (...a) => console.warn(...a),
      }),
  )
  const live = useLiveStatus()
  useLiveFrames(
    ['all:1s', 'stream'],
    useCallback((f: LiveServerMessage) => model.handleFrame(f), [model]),
  )
  useEffect(() => {
    model.setStatus(live.status)
  }, [model, live.status])
  useSyncExternalStore(model.subscribe, model.getVersion)
  return { model, live }
}
