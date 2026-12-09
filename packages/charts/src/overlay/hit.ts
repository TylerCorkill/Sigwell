// Hit testing for the tooltip (T26): nearest x index for lines, rect / bucket / category lookup for bars.
// Pure TypeScript on the wrapper's own copy of the data (never asks Rust), unit tested with Vitest.

import type { Bucket, ChartSpec, ColumnsData, Layout, RectsData } from '../types'
import { BUCKET_MS, bucketFromSpacing, medianSpacing } from './format'

// ---- lines -----------------------------------------------------------------------

/** Index of the point with the x nearest to `v` (ties go to the earlier point); `-1` for no points. */
export function nearestIndex(x: ArrayLike<number>, v: number): number {
  const n = x.length
  if (n === 0 || Number.isNaN(v)) return -1
  // first index with x >= v
  let lo = 0
  let hi = n
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (x[mid]! < v) lo = mid + 1
    else hi = mid
  }
  if (lo === 0) return 0
  if (lo === n) return n - 1
  return v - x[lo - 1]! <= x[lo]! - v ? lo - 1 : lo
}

export interface SeriesRow {
  /** index into `keys` */
  series: number
  key: string
  color: number
  value: number
}

export const MAX_ROWS = 10

/**
 * The tooltip rows of a line chart at point `i`: every visible series with a finite value, sorted by value
 * descending (ties keep series order), at most `max`; `more` counts the rest. NaN values are left out.
 */
export function lineRows(
  cols: ColumnsData,
  i: number,
  hidden: Uint8Array | null = null,
  max = MAX_ROWS,
): { rows: SeriesRow[]; more: number } {
  const all: SeriesRow[] = []
  for (let s = 0; s < cols.y.length; s++) {
    if (hidden?.[s]) continue
    const v = cols.y[s]![i]
    if (v === undefined || !Number.isFinite(v)) continue
    all.push({ series: s, key: cols.keys[s] ?? String(s), color: cols.colors[s] ?? 0, value: v })
  }
  all.sort((a, b) => b.value - a.value || a.series - b.series)
  return { rows: all.slice(0, max), more: Math.max(0, all.length - max) }
}

// ---- bucket of the data --------------------------------------------------------------

/** `spec.x.bucket`, or inferred from the median spacing of the (distinct, sorted) x values. */
export function resolveBucket(spec: ChartSpec, xs: ArrayLike<number> | null): Bucket {
  if (spec.x.bucket) return spec.x.bucket
  if (!xs || xs.length < 2) return 'day'
  return bucketFromSpacing(
    medianSpacing(xs.length > 2001 ? Array.from({ length: 2001 }, (_, i) => xs[i]!) : xs),
  )
}

const lineBucketCache = new WeakMap<ColumnsData, Bucket>()

export function columnsBucket(spec: ChartSpec, cols: ColumnsData): Bucket {
  if (spec.x.bucket) return spec.x.bucket
  let b = lineBucketCache.get(cols)
  if (!b) {
    b = resolveBucket(spec, cols.x)
    lineBucketCache.set(cols, b)
  }
  return b
}

// ---- rects -----------------------------------------------------------------------------

export interface RectsMeta {
  /** min(x0) over all rects (the bucket origin) */
  minX0: number
  /** bucket ordinals present, ascending (time axes only) */
  buckets: number[]
  bucket: Bucket
  bucketMs: number
}

const metaCache = new WeakMap<RectsData, Map<string, RectsMeta>>()

/** Bucket ordinal of a rect: `floor((centre - min(x0)) / bucketMs)`, tolerant of float noise. */
export function bucketOrdinal(centre: number, minX0: number, bucketMs: number): number {
  return Math.floor((centre - minX0) / bucketMs + 1e-9)
}

/** Per-data facts for time-axis bars; memoised on the `rects` object and the spec's bucket. */
export function rectsMeta(r: RectsData, spec: ChartSpec): RectsMeta {
  const id = spec.x.bucket ?? ''
  let byBucket = metaCache.get(r)
  const hit = byBucket?.get(id)
  if (hit) return hit
  let minX0 = Infinity
  for (let i = 0; i < r.x0.length; i++) {
    const a = Math.min(r.x0[i]!, r.x1[i]!)
    if (a < minX0) minX0 = a
  }
  if (!Number.isFinite(minX0)) minX0 = 0
  let bucket = spec.x.bucket
  if (!bucket) {
    const starts = Array.from(new Set(Array.from(r.x0))).sort((a, b) => a - b)
    bucket = bucketFromSpacing(medianSpacing(starts))
  }
  const bucketMs = BUCKET_MS[bucket]
  const seen = new Set<number>()
  for (let i = 0; i < r.x0.length; i++) {
    seen.add(bucketOrdinal((r.x0[i]! + r.x1[i]!) / 2, minX0, bucketMs))
  }
  const meta: RectsMeta = { minX0, bucket, bucketMs, buckets: [...seen].sort((a, b) => a - b) }
  if (!byBucket) metaCache.set(r, (byBucket = new Map()))
  byBucket.set(id, meta)
  return meta
}

/** Index of the rect under `(dx, dy)` in data units (the last one wins: it is drawn on top), `-1` for none. */
export function hitRect(r: RectsData, dx: number, dy: number): number {
  for (let i = r.x0.length - 1; i >= 0; i--) {
    const xa = Math.min(r.x0[i]!, r.x1[i]!)
    const xb = Math.max(r.x0[i]!, r.x1[i]!)
    if (dx < xa || dx > xb) continue
    const ya = Math.min(r.y0[i]!, r.y1[i]!)
    const yb = Math.max(r.y0[i]!, r.y1[i]!)
    if (dy >= ya && dy <= yb) return i
  }
  return -1
}

/** Index of any rect whose x range contains `dx` (the pointer is in a bar's column but above it), `-1` for none. */
export function hitColumn(r: RectsData, dx: number): number {
  for (let i = r.x0.length - 1; i >= 0; i--) {
    if (dx >= Math.min(r.x0[i]!, r.x1[i]!) && dx <= Math.max(r.x0[i]!, r.x1[i]!)) return i
  }
  return -1
}

/** The rect whose x range is nearest to `dx` (pointer in the gap between bars), `-1` when none is within `maxDist`. */
export function nearestColumn(r: RectsData, dx: number, maxDist: number): number {
  let best = -1
  let bestD = maxDist
  for (let i = 0; i < r.x0.length; i++) {
    const lo = Math.min(r.x0[i]!, r.x1[i]!)
    const hi = Math.max(r.x0[i]!, r.x1[i]!)
    const d = dx < lo ? lo - dx : dx > hi ? dx - hi : 0
    if (d < bestD || (d === 0 && best < 0)) {
      bestD = d
      best = i
    }
  }
  return best
}

export interface BarRow {
  series: number
  key: string
  color: number
  /** `y1 - y0` */
  value: number
}

export interface BucketRows {
  /** start of the bucket (ms, the smallest x0 of its rects) */
  start: number
  /** the largest x1 of its rects */
  end: number
  rows: BarRow[]
  more: number
  /** sum of every row, for `stacked_bar` */
  total: number | null
}

/**
 * Every rect of bucket `ordinal` as a row (series key + `y1 - y0`), sorted descending, at most `max`, plus the total
 * for stacked bars. Hidden series are left out.
 */
export function bucketRows(
  r: RectsData,
  spec: ChartSpec,
  ordinal: number,
  hidden: Uint8Array | null = null,
  max = MAX_ROWS,
): BucketRows {
  const meta = rectsMeta(r, spec)
  const rows: BarRow[] = []
  let start = Infinity
  let end = -Infinity
  for (let i = 0; i < r.x0.length; i++) {
    const lo = Math.min(r.x0[i]!, r.x1[i]!)
    if (bucketOrdinal((r.x0[i]! + r.x1[i]!) / 2, meta.minX0, meta.bucketMs) !== ordinal) continue
    if (lo < start) start = lo
    end = Math.max(end, r.x0[i]!, r.x1[i]!)
    const s = r.series[i]!
    if (hidden?.[s]) continue
    rows.push({
      series: s,
      key: r.keys[s] ?? String(s),
      color: r.color[i]!,
      value: r.y1[i]! - r.y0[i]!,
    })
  }
  rows.sort((a, b) => b.value - a.value || a.series - b.series)
  const total = spec.kind === 'stacked_bar' ? rows.reduce((t, row) => t + row.value, 0) : null
  return {
    start: Number.isFinite(start) ? start : 0,
    end: Number.isFinite(end) ? end : 0,
    rows: rows.slice(0, max),
    more: Math.max(0, rows.length - max),
    total,
  }
}

/** Category index of a rect on the category axis: `round((y0 + y1) / 2)` for y categories, `round((x0 + x1) / 2)` for x. */
export function categoryIndex(r: RectsData, i: number, axis: 'x' | 'y'): number {
  return Math.round(axis === 'y' ? (r.y0[i]! + r.y1[i]!) / 2 : (r.x0[i]! + r.x1[i]!) / 2)
}

/** The rects of one category (all series) as rows; the value is the extent along the value axis. */
export function categoryRows(
  r: RectsData,
  index: number,
  axis: 'x' | 'y',
  hidden: Uint8Array | null = null,
): BarRow[] {
  const rows: BarRow[] = []
  for (let i = 0; i < r.x0.length; i++) {
    if (categoryIndex(r, i, axis) !== index) continue
    const s = r.series[i]!
    if (hidden?.[s]) continue
    const value = axis === 'y' ? r.x1[i]! - r.x0[i]! : r.y1[i]! - r.y0[i]!
    rows.push({ series: s, key: r.keys[s] ?? String(s), color: r.color[i]!, value })
  }
  return rows.sort((a, b) => b.value - a.value || a.series - b.series)
}

// ---- scales (CSS px <-> data) from `layout()` ---------------------------------------------

export function pxToX(layout: Layout, px: number): number {
  const [d0, d1] = layout.x.domain
  const { x, w } = layout.plot
  return w > 0 ? d0 + ((px - x) / w) * (d1 - d0) : d0
}

export function xToPx(layout: Layout, v: number): number {
  const [d0, d1] = layout.x.domain
  const { x, w } = layout.plot
  return d1 > d0 ? x + ((v - d0) / (d1 - d0)) * w : x
}

/** Value axis y (linear or log) to CSS px; y grows downward. */
export function yToPx(layout: Layout, v: number, log = false): number {
  const [d0, d1] = layout.y.domain
  const { y, h } = layout.plot
  if (log) {
    const a = Math.log10(d0)
    const b = Math.log10(d1)
    return b > a ? y + h - ((Math.log10(Math.max(v, d0)) - a) / (b - a)) * h : y + h
  }
  return d1 > d0 ? y + h - ((v - d0) / (d1 - d0)) * h : y + h
}

/** Inverse of `yToPx` for linear value axes and category axes (a category axis runs top-down: index 0 on top). */
export function pxToY(layout: Layout, px: number, log = false, category = false): number {
  const [d0, d1] = layout.y.domain
  const { y, h } = layout.plot
  if (h <= 0) return d0
  if (category) return d0 + ((px - y) / h) * (d1 - d0)
  const t = (y + h - px) / h
  if (log) return Math.pow(10, Math.log10(d0) + t * (Math.log10(d1) - Math.log10(d0)))
  return d0 + t * (d1 - d0)
}
