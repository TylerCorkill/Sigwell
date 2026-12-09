// The tooltip view model (T26): pointer / keyboard position to header, rows, crosshair and text. Pure TypeScript.
// "Position" = the index of a point (lines), of a bucket in time order (time bars) or of a category.

import type { ChartSpec, ColumnsData, Layout, RectsData } from '../types'
import { compact, formatBucket, formatValue } from './format'
import {
  bucketOrdinal,
  bucketRows,
  categoryIndex,
  categoryRows,
  columnsBucket,
  nearestColumn,
  hitRect,
  lineRows,
  nearestIndex,
  pxToX,
  pxToY,
  rectsMeta,
  xToPx,
  yToPx,
} from './hit'

export interface Active {
  /** point index / bucket position / category index */
  index: number
  /** series under the pointer (highlight), or null */
  series: number | null
  /** pointer y in CSS px; null for keyboard (the tooltip then sits near the top of the plot) */
  py: number | null
}

export interface TipRow {
  series: number
  key: string
  color: string
  value: string
}

export interface TipModel {
  header: string
  rows: TipRow[]
  more: number
  total: string | null
  /** what the aria-live region says */
  text: string
  /** CSS px: where the tooltip hangs off (12 px to the right of it) */
  x: number
  y: number
  crosshair: number | null
  dots: { x: number; y: number; color: string }[]
  band: { x: number; y: number; w: number; h: number } | null
}

export type Kind = 'lines' | 'time-bars' | 'category-bars'

export function kindOf(
  spec: ChartSpec,
  cols: ColumnsData | null,
  rects: RectsData | null,
): Kind | null {
  if (rects && rects.x0.length > 0) {
    return spec.x.type === 'category' || spec.y.type === 'category' ? 'category-bars' : 'time-bars'
  }
  if (cols && cols.x.length > 0) return 'lines'
  return null
}

export const css = (c: number) => `#${(c >>> 8).toString(16).padStart(6, '0')}`

const catAxis = (spec: ChartSpec): 'x' | 'y' => (spec.y.type === 'category' ? 'y' : 'x')

/** Number of positions the keyboard can visit. */
export function positionCount(
  spec: ChartSpec,
  cols: ColumnsData | null,
  rects: RectsData | null,
): number {
  switch (kindOf(spec, cols, rects)) {
    case 'lines':
      return cols!.x.length
    case 'time-bars':
      return rectsMeta(rects!, spec).buckets.length
    case 'category-bars':
      return spec.categories?.length ?? rects!.keys.length
    default:
      return 0
  }
}

function bucketPosition(buckets: number[], ordinal: number): number {
  let lo = 0
  let hi = buckets.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    if (buckets[mid]! < ordinal) lo = mid + 1
    else if (buckets[mid]! > ordinal) hi = mid - 1
    else return mid
  }
  return Math.max(0, Math.min(buckets.length - 1, lo))
}

/** Pointer (CSS px relative to the canvas) to the active position, or null when outside the plot / no data. */
export function locate(
  spec: ChartSpec,
  layout: Layout,
  cols: ColumnsData | null,
  rects: RectsData | null,
  hidden: Uint8Array | null,
  px: number,
  py: number,
): Active | null {
  const { plot } = layout
  if (px < plot.x || px > plot.x + plot.w || py < plot.y || py > plot.y + plot.h) return null
  const log = spec.y.type === 'log'
  switch (kindOf(spec, cols, rects)) {
    case 'lines': {
      const i = nearestIndex(cols!.x, pxToX(layout, px))
      if (i < 0) return null
      // the series whose point at i is nearest to the pointer (within 24 px) is highlighted
      let best: number | null = null
      let bestD = 24
      for (let s = 0; s < cols!.y.length; s++) {
        if (hidden?.[s]) continue
        const v = cols!.y[s]![i]!
        if (!Number.isFinite(v)) continue
        const d = Math.abs(yToPx(layout, v, log) - py)
        if (d < bestD) {
          bestD = d
          best = s
        }
      }
      return { index: i, series: best, py }
    }
    case 'time-bars': {
      const r = rects!
      const dx = pxToX(layout, px)
      const dy = pxToY(layout, py, log)
      let i = hitRect(r, dx, dy)
      const exact = i >= 0
      const meta = rectsMeta(r, spec)
      if (i < 0) i = nearestColumn(r, dx, meta.bucketMs / 2)
      if (i < 0) return null
      const ord = bucketOrdinal((r.x0[i]! + r.x1[i]!) / 2, meta.minX0, meta.bucketMs)
      return { index: bucketPosition(meta.buckets, ord), series: exact ? r.series[i]! : null, py }
    }
    case 'category-bars': {
      const r = rects!
      const axis = catAxis(spec)
      const n = spec.categories?.length ?? r.keys.length
      const idx = Math.round(axis === 'y' ? pxToY(layout, py, false, true) : pxToX(layout, px))
      if (idx < 0 || idx >= n) return null
      let series: number | null = null
      for (let i = 0; i < r.x0.length; i++) {
        if (categoryIndex(r, i, axis) === idx) {
          series = r.series[i]!
          break
        }
      }
      return { index: idx, series, py }
    }
    default:
      return null
  }
}

function makeText(header: string, rows: TipRow[], more: number, total: string | null): string {
  const parts = rows.map((r) => `${r.key} ${r.value}`)
  if (more > 0) parts.push(`+${more} more`)
  if (total !== null) parts.push(`Total ${total}`)
  return parts.length ? `${header}. ${parts.join(', ')}` : header
}

/** The tooltip for `index`, or null when there is nothing to show. */
export function buildTip(
  spec: ChartSpec,
  layout: Layout,
  cols: ColumnsData | null,
  rects: RectsData | null,
  hidden: Uint8Array | null,
  index: number,
): TipModel | null {
  const { plot } = layout
  const fmt = (v: number) => formatValue(v, spec.yFormat)
  switch (kindOf(spec, cols, rects)) {
    case 'lines': {
      const c = cols!
      const i = Math.max(0, Math.min(c.x.length - 1, index))
      const x = c.x[i]!
      const header =
        spec.x.type === 'time' ? formatBucket(x, columnsBucket(spec, c)) : fmt(x) || compact(x)
      const { rows, more } = lineRows(c, i, hidden)
      const px = xToPx(layout, x)
      const log = spec.y.type === 'log'
      const tipRows = rows.map((r) => ({
        series: r.series,
        key: r.key,
        color: css(r.color),
        value: fmt(r.value),
      }))
      return {
        header,
        rows: tipRows,
        more,
        total: null,
        text: makeText(header, tipRows, more, null),
        x: px,
        y: plot.y,
        crosshair: px,
        dots: rows.map((r) => ({ x: px, y: yToPx(layout, r.value, log), color: css(r.color) })),
        band: null,
      }
    }
    case 'time-bars': {
      const r = rects!
      const meta = rectsMeta(r, spec)
      const pos = Math.max(0, Math.min(meta.buckets.length - 1, index))
      const b = bucketRows(r, spec, meta.buckets[pos]!, hidden)
      const header = formatBucket(b.start, meta.bucket)
      const rows = b.rows.map((row) => ({
        series: row.series,
        key: row.key,
        color: css(row.color),
        value: fmt(row.value),
      }))
      const total = b.total === null ? null : fmt(b.total)
      const x0 = xToPx(layout, b.start)
      const x1 = xToPx(layout, b.end)
      return {
        header,
        rows,
        more: b.more,
        total,
        text: makeText(header, rows, b.more, total),
        x: x1,
        y: plot.y,
        crosshair: null,
        dots: [],
        band: { x: x0, y: plot.y, w: Math.max(1, x1 - x0), h: plot.h },
      }
    }
    case 'category-bars': {
      const r = rects!
      const axis = catAxis(spec)
      const n = spec.categories?.length ?? r.keys.length
      const idx = Math.max(0, Math.min(n - 1, index))
      // One row: the full category label + the value (no header).
      const label = spec.categories?.[idx] ?? r.keys[idx] ?? String(idx)
      const rows = categoryRows(r, idx, axis, hidden)
        .slice(0, 1)
        .map((row) => ({
          series: row.series,
          key: label,
          color: css(row.color),
          value: fmt(row.value),
        }))
      const bandLen = (axis === 'y' ? plot.h : plot.w) / Math.max(1, n)
      const tick = (axis === 'y' ? layout.y : layout.x).ticks.find((t) => t.value === idx)
      const centre =
        tick?.px ?? (axis === 'y' ? plot.y + (idx + 0.5) * bandLen : plot.x + (idx + 0.5) * bandLen)
      const band =
        axis === 'y'
          ? { x: plot.x, y: centre - bandLen / 2, w: plot.w, h: bandLen }
          : { x: centre - bandLen / 2, y: plot.y, w: bandLen, h: plot.h }
      // The tooltip hangs off the end of the bar.
      let end = 0
      for (let i = 0; i < r.x0.length; i++) {
        if (categoryIndex(r, i, axis) !== idx) continue
        end = axis === 'y' ? Math.max(r.x0[i]!, r.x1[i]!) : Math.max(r.y0[i]!, r.y1[i]!)
        break
      }
      return {
        header: '',
        rows,
        more: 0,
        total: null,
        text: rows.length ? `${label} ${rows[0]!.value}` : label,
        x: axis === 'y' ? xToPx(layout, end) : centre,
        y: axis === 'y' ? centre : yToPx(layout, end, spec.y.type === 'log'),
        crosshair: null,
        dots: [],
        band,
      }
    }
    default:
      return null
  }
}
