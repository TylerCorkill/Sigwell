// Push buffering, throttling and frame building for LiveDO WebSockets (T15). Pure: no sockets, no timers.
import type { LiveEvent, LiveIngestEvent } from '@analytics/spec'
import type { IngestDelta } from './live-do'
import {
  BACKFILL_WINDOW_SEC,
  FLUSH_INTERVAL_MS,
  MAX_EVENTS_PER_FRAME,
  type ServerFrame,
} from './protocol'
import { FUTURE_CLAMP_MS } from './windows'

export interface PendingState {
  /** t -> event -> increment, for all: / event: channels. */
  ticks: Map<number, Map<string, number>>
  /** Buffered LiveEvents for `stream` (max 100). */
  events: LiveEvent[]
  dropped: number
}

export interface PushState {
  pending: Map<string, PendingState>
  lastFlush: Map<string, number>
}

export function newPushState(): PushState {
  return { pending: new Map(), lastFlush: new Map() }
}

const ser = (f: ServerFrame): string => JSON.stringify(f)

interface ParsedChannel {
  kind: 'all' | 'event' | 'stream'
  name?: string
  res?: '1s' | '10s'
}

export function parseChannel(channel: string): ParsedChannel | null {
  if (channel === 'stream') return { kind: 'stream' }
  const m = /^(?:(all)|event:([^:]+)):(1s|10s)$/.exec(channel)
  if (!m) return null
  const res = m[3] as '1s' | '10s'
  return m[1] ? { kind: 'all', res } : { kind: 'event', name: m[2], res }
}

export function toLiveEvent(e: LiveIngestEvent, receivedAt: number): LiveEvent {
  return {
    messageId: e.messageId,
    event: e.event,
    timestamp: new Date(Math.min(e.ts, receivedAt + FUTURE_CLAMP_MS)).toISOString(),
    receivedAt: new Date(receivedAt).toISOString(),
    who: e.who,
    country: e.country,
    ...(e.os !== undefined ? { os: e.os } : {}),
    ...(e.path !== undefined ? { path: e.path } : {}),
  }
}

/** Merge one batch into the pending state of a subscribed channel. */
export function mergeIntoChannel(state: PushState, channel: string, delta: IngestDelta): void {
  const ch = parseChannel(channel)
  if (!ch) return
  let p = state.pending.get(channel)
  const get = (): PendingState => {
    if (!p) state.pending.set(channel, (p = { ticks: new Map(), events: [], dropped: 0 }))
    return p
  }
  if (ch.kind === 'stream') {
    for (const e of delta.events) {
      const s = get()
      if (s.events.length >= MAX_EVENTS_PER_FRAME) s.dropped++
      else s.events.push(toLiveEvent(e, delta.receivedAt))
    }
    return
  }
  const src = ch.res === '1s' ? delta.seconds : delta.tenSeconds
  for (const [t, byEvent] of src) {
    for (const [name, n] of byEvent) {
      if (ch.kind === 'event' && name !== ch.name) continue
      const s = get()
      let m = s.ticks.get(t)
      if (!m) s.ticks.set(t, (m = new Map()))
      m.set(name, (m.get(name) ?? 0) + n)
    }
  }
}

/** True when the channel may flush at `now` (never flushed, or >= 1000 ms since the last flush). */
export function isDue(state: PushState, channel: string, now: number): boolean {
  const last = state.lastFlush.get(channel)
  return last === undefined || now - last >= FLUSH_INTERVAL_MS
}

/**
 * Build the frames of a channel's pending data (ticks ascending by t, or one events frame),
 * clear them, and record lastFlush only if at least one frame was built.
 */
export function flushChannel(state: PushState, channel: string, now: number): string[] {
  const p = state.pending.get(channel)
  state.pending.delete(channel)
  if (!p) return []
  const frames: string[] = []
  for (const t of [...p.ticks.keys()].sort((a, b) => a - b)) {
    const counts = Object.fromEntries(p.ticks.get(t)!)
    frames.push(ser({ v: 1, type: 'tick', channel, t, counts }))
  }
  if (p.events.length > 0) {
    frames.push(
      ser({ v: 1, type: 'events', channel: 'stream', events: p.events, dropped: p.dropped }),
    )
  }
  if (frames.length > 0) state.lastFlush.set(channel, now)
  return frames
}

/** Drop pending/lastFlush of channels nobody subscribes to. */
export function dropUnsubscribed(state: PushState, subscribed: Set<string>): void {
  for (const c of [...state.pending.keys()]) if (!subscribed.has(c)) state.pending.delete(c)
  for (const c of [...state.lastFlush.keys()]) if (!subscribed.has(c)) state.lastFlush.delete(c)
}

/** One rollup_delta frame per late day, ascending. */
export function rollupDeltaFrames(delta: IngestDelta): string[] {
  return [...delta.lateDays.keys()].sort().map((day) =>
    ser({
      v: 1,
      type: 'rollup_delta',
      day,
      counts: Object.fromEntries(delta.lateDays.get(day)!),
    }),
  )
}

/** Bucket start (unix s) from which `hello` backfills. */
export function backfillCutoff(nowMs: number): number {
  return Math.floor((nowMs / 1000 - BACKFILL_WINDOW_SEC) / 10) * 10
}

export function helloFrame(projectId: string, nowMs: number, buckets: [number, number][]): string {
  return ser({
    v: 1,
    type: 'hello',
    projectId,
    serverTime: new Date(nowMs).toISOString(),
    backfill: { channel: 'all:10s', buckets },
  })
}
