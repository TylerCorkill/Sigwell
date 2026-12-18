// Pure window math for LiveDO (T14). No DO or SQL here so it is unit-testable.
import type { LiveIngestSummary } from '@analytics/spec'

export const LIVE_WINDOW_MS = 900_000 // 15 min: live_10s
export const SECONDS_WINDOW_MS = 120_000 // 2 min: in-memory 1 s buckets
export const ROLLUP_5M_RETENTION_MS = 30 * 86_400_000
export const FUTURE_CLAMP_MS = 3_600_000

export function bucket10s(ts: number): number {
  return Math.floor(ts / 10_000) * 10
}

export function bucket5m(ts: number): number {
  return Math.floor(ts / 300_000) * 300
}

/** UTC day "YYYY-MM-DD" of a ms epoch. */
export function utcDay(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10)
}

export interface Aggregated {
  live10s: Map<string, { bucket: number; event: string; count: number }>
  /** Computed but not written since T04 (LiveDO.ingest); kept so readRollup5m can return. */
  rollup5m: Map<string, { bucket: number; event: string; count: number }>
  rollupDay: Map<string, { day: string; event: string; country: string; count: number }>
  /** unix second -> event -> weighted count (events with ts >= receivedAt - 120 s) */
  seconds: Map<number, Map<string, number>>
  /** event-time day < summary.day -> event -> weighted count */
  lateDays: Map<string, Map<string, number>>
  /** 10 s bucket start -> event -> weighted count, the same increments as live10s (T15 push) */
  tenSeconds: Map<number, Map<string, number>>
  /** number of events whose ts was clamped to receivedAt + 1 h */
  clamped: number
}

function bump<V extends { count: number }>(m: Map<string, V>, k: string, make: () => V, w: number) {
  const cur = m.get(k)
  if (cur) cur.count += w
  else m.set(k, make())
}

function bumpNested<K>(m: Map<K, Map<string, number>>, a: K, b: string, w: number) {
  let inner = m.get(a)
  if (!inner) m.set(a, (inner = new Map()))
  inner.set(b, (inner.get(b) ?? 0) + w)
}

export function aggregate(summary: LiveIngestSummary): Aggregated {
  const out: Aggregated = {
    live10s: new Map(),
    rollup5m: new Map(),
    rollupDay: new Map(),
    seconds: new Map(),
    lateDays: new Map(),
    tenSeconds: new Map(),
    clamped: 0,
  }
  const { receivedAt } = summary
  const maxTs = receivedAt + FUTURE_CLAMP_MS
  for (const e of summary.events) {
    let ts = e.ts
    if (ts > maxTs) {
      ts = maxTs
      out.clamped++
    }
    const w = e.weight
    if (ts >= receivedAt - LIVE_WINDOW_MS) {
      const bucket = bucket10s(ts)
      bump(
        out.live10s,
        `${bucket}\u0000${e.event}`,
        () => ({ bucket, event: e.event, count: w }),
        w,
      )
    }
    if (ts >= receivedAt - ROLLUP_5M_RETENTION_MS) {
      const bucket = bucket5m(ts)
      bump(
        out.rollup5m,
        `${bucket}\u0000${e.event}`,
        () => ({ bucket, event: e.event, count: w }),
        w,
      )
    }
    const day = utcDay(ts)
    bump(
      out.rollupDay,
      `${day}\u0000${e.event}\u0000${e.country}`,
      () => ({ day, event: e.event, country: e.country, count: w }),
      w,
    )
    if (day < summary.day) bumpNested(out.lateDays, day, e.event, w)
    if (ts >= receivedAt - SECONDS_WINDOW_MS) {
      bumpNested(out.seconds, Math.floor(ts / 1000), e.event, w)
    }
  }
  for (const r of out.live10s.values()) bumpNested(out.tenSeconds, r.bucket, r.event, r.count)
  return out
}
