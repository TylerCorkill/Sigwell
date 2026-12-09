import type { CompiledAe } from './compile'
import type { InsightsQuery, InsightsResult, Series } from '../types'

/** One row of the AE SQL API `data` array. Numbers may arrive as strings. */
export interface AeRow {
  t: number | string
  event: string
  dim?: string | null
  value?: number | string | null
  max_si?: number | string | null
}

export const MAX_SERIES_PER_EVENT = 10

const num = (v: unknown): number => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}
const zeros = (n: number) => new Array<number>(n).fill(0)

export function shapeAeResult(
  rows: readonly AeRow[],
  compiled: Pick<CompiledAe, 'startMs' | 'endMs' | 'bucketMs'>,
  q: InsightsQuery,
): Omit<InsightsResult, 'meta'> & { sampled: boolean } {
  const { startMs, endMs, bucketMs } = compiled
  const n = Math.max(0, Math.round((endMs - startMs) / bucketMs))
  const timestamps = Array.from({ length: n }, (_, i) => (startMs + i * bucketMs) / 1000)
  const sampled = rows.some((r) => Number(r.max_si) > 1)
  const events = new Set(q.events)
  const hasBreakdown = q.breakdown !== 'none'

  // event -> dim ('' when no breakdown) -> per-bucket values
  const acc = new Map<string, Map<string, number[]>>()
  for (const r of rows) {
    const idx = (Number(r.t) - startMs) / bucketMs
    if (!Number.isInteger(idx) || idx < 0 || idx >= n) continue
    if (!events.has(r.event)) continue
    const dim = hasBreakdown ? (r.dim == null || r.dim === '' ? '(none)' : String(r.dim)) : ''
    let byDim = acc.get(r.event)
    if (!byDim) acc.set(r.event, (byDim = new Map()))
    let data = byDim.get(dim)
    if (!data) byDim.set(dim, (data = zeros(n)))
    data[idx]! += num(r.value)
  }

  const multi = q.events.length > 1
  const label = (event: string, dim: string) => (multi ? `${event} · ${dim}` : dim)
  const series: Series[] = []
  for (const event of q.events) {
    const byDim = acc.get(event)
    if (!hasBreakdown) {
      series.push({ label: event, data: byDim?.get('') ?? zeros(n) })
      continue
    }
    if (!byDim) continue
    const ranked = [...byDim.entries()]
      .map(([dim, data]) => ({ dim, data, total: data.reduce((a, b) => a + b, 0) }))
      .sort((a, b) => b.total - a.total || (a.dim < b.dim ? -1 : a.dim > b.dim ? 1 : 0))
    for (const d of ranked.slice(0, MAX_SERIES_PER_EVENT)) {
      series.push({ label: label(event, d.dim), data: d.data })
    }
    if (ranked.length > MAX_SERIES_PER_EVENT) {
      const other = zeros(n)
      for (const d of ranked.slice(MAX_SERIES_PER_EVENT)) d.data.forEach((v, i) => (other[i]! += v))
      series.push({ label: label(event, 'Other'), data: other })
    }
  }
  return { timestamps, series, sampled }
}
