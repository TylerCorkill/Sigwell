// Layout helpers for primitive R (T25): turn per-bucket query series (`InsightsResult`) or top-N rows into `rects`.
// Pure TypeScript, no DOM. They are not query maths (no binning, no sorting, no "Other" folding): the renderer draws
// the rects it is given (09 section 4.1). Pages that already get offsets from the query (T35) build `rects` directly.

import type { RectsData } from './types'

export interface BarsFromSeriesInput {
  /** Bucket starts, **seconds** (`InsightsResult` convention). */
  timestamps: number[]
  /** Bucket width in ms: minute 60000, hour 3600000, day 86400000, week 604800000. */
  intervalMs: number
  /** `NaN`, `null` and `undefined` values are missing buckets (no rect, nothing added to a stack). */
  series: { key: string; data: Array<number | null | undefined> }[]
  /** `'#rrggbb'` */
  colorFor: (key: string) => string
  mode: 'grouped' | 'stacked'
  /** Fraction of the bucket left empty, default 0.2, clamped to `[0, 0.9]`. */
  gap?: number
}

/** `'#rrggbb'` to `0xRRGGBBFF`. */
export function rgba(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) throw new Error(`colour must be #rrggbb: ${hex}`)
  return ((parseInt(m[1]!, 16) << 8) | 0xff) >>> 0
}

const isValue = (v: number | null | undefined): v is number =>
  typeof v === 'number' && !Number.isNaN(v)

/**
 * Vertical bars per bucket. `stacked`: one stack per bucket, cumulative sum in series order (`y0` = sum of the
 * previous series, `y1 = y0 + value`; zero values make no rect; negative values throw). `grouped`: the bar width is
 * split evenly between the series, each series keeps its slot even when its value is 0 or missing.
 */
export function barsFromSeries(input: BarsFromSeriesInput): RectsData {
  const { timestamps, intervalMs, series, colorFor, mode } = input
  for (const s of series) {
    if (s.data.length !== timestamps.length)
      throw new Error(`series ${s.key} length != timestamps length`)
  }
  if (!(intervalMs > 0)) throw new Error('intervalMs must be > 0')
  const gap = Math.min(0.9, Math.max(0, input.gap ?? 0.2))

  const cap = timestamps.length * series.length
  const x0 = new Float64Array(cap)
  const x1 = new Float64Array(cap)
  const y0 = new Float32Array(cap)
  const y1 = new Float32Array(cap)
  const color = new Uint32Array(cap)
  const seriesIdx = new Uint16Array(cap)
  let n = 0
  const push = (a: number, b: number, lo: number, hi: number, c: number, s: number) => {
    x0[n] = a
    x1[n] = b
    y0[n] = lo
    y1[n] = hi
    color[n] = c
    seriesIdx[n] = s
    n++
  }

  const colors = series.map((s) => rgba(colorFor(s.key)))
  const width = (1 - gap) * intervalMs
  const inset = (gap * intervalMs) / 2
  const slot = width / Math.max(1, series.length)
  const below = new Float64Array(timestamps.length) // stacked: sum of the series drawn so far

  series.forEach((s, si) => {
    for (let i = 0; i < timestamps.length; i++) {
      const v = s.data[i]
      if (!isValue(v)) continue
      const t = timestamps[i]! * 1000
      if (mode === 'stacked') {
        if (v < 0) throw new Error('stacked bars need non-negative values')
        if (v === 0) continue
        push(t + inset, t + inset + width, below[i]!, below[i]! + v, colors[si]!, si)
        below[i] = below[i]! + v
      } else {
        if (v === 0) continue
        const left = t + inset + si * slot
        // y0 is the baseline end; Rust normalises a reversed pair.
        if (v > 0) push(left, left + slot, 0, v, colors[si]!, si)
        else push(left, left + slot, v, 0, colors[si]!, si)
      }
    }
  })

  return {
    shape: 'rects',
    x0: x0.slice(0, n),
    x1: x1.slice(0, n),
    y0: y0.slice(0, n),
    y1: y1.slice(0, n),
    color: color.slice(0, n),
    series: seriesIdx.slice(0, n),
    keys: series.map((s) => s.key),
  }
}

/**
 * Horizontal top-N bars in screen terms: category `i` is `x0 = 0, x1 = value, y0 = i - 0.4, y1 = i + 0.4`. Rows keep
 * the given order (the caller sorts by value desc and folds the tail into `Other`). Use with
 * `spec.y = { type: 'category' }`, `spec.x = { type: 'linear' }` and `spec.categories = categories`.
 */
export function topNBars(input: {
  rows: { key: string; value: number }[]
  colorFor: (key: string) => string
}): { data: RectsData; categories: string[] } {
  const { rows, colorFor } = input
  const n = rows.length
  const x1 = Float64Array.from(rows, (r) => r.value)
  const data: RectsData = {
    shape: 'rects',
    x0: new Float64Array(n),
    x1,
    y0: Float32Array.from(rows, (_, i) => i - 0.4),
    y1: Float32Array.from(rows, (_, i) => i + 0.4),
    color: Uint32Array.from(rows, (r) => rgba(colorFor(r.key))),
    series: Uint16Array.from(rows, (_, i) => i),
    keys: rows.map((r) => r.key),
  }
  return { data, categories: data.keys }
}
