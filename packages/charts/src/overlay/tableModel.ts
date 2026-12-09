// The data table behind every chart (T26): the accessible version of the picture and the source of "Copy data as
// CSV". Pure TypeScript. At most 1,000 rows are formatted for the DOM; the CSV has every row.

import type { ChartSpec, ColumnsData, RectsData } from '../types'
import { compact, floorBucket, formatBucket, formatValue, isoUtc } from './format'
import { bucketOrdinal, columnsBucket, rectsMeta } from './hit'

export const MAX_TABLE_ROWS = 1000

export interface TableModel {
  /** `spec.ariaLabel`, plus ` (showing 1,000 of N rows)` when capped */
  caption: string
  columns: string[]
  /** every row of the data, not just the shown ones */
  totalRows: number
  /** the formatted rows that go in the DOM (<= 1,000) */
  rows: string[][]
  /** RFC 4180: header + every row, raw numbers, ISO 8601 UTC times, CRLF between lines, no trailing newline */
  csv(): string
}

const n0 = (v: number) => v.toLocaleString('en-US')

export function csvField(v: string | number): string {
  const s = typeof v === 'number' ? String(v) : v
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** A float32 value without the float32 noise (`120.30000305175781` becomes `120.3`). */
function raw(v: number): string {
  return Number.isFinite(v) ? String(Number(v.toPrecision(8))) : ''
}

function empty(spec: ChartSpec): TableModel {
  return {
    caption: spec.ariaLabel,
    columns: ['x'],
    totalRows: 0,
    rows: [['No data']],
    csv: () => 'x',
  }
}

function finish(
  spec: ChartSpec,
  columns: string[],
  total: number,
  rows: string[][],
  csvRows: () => Iterable<string>,
): TableModel {
  const capped = total > rows.length
  return {
    caption: capped
      ? `${spec.ariaLabel} (showing ${n0(rows.length)} of ${n0(total)} rows)`
      : spec.ariaLabel,
    columns,
    totalRows: total,
    rows,
    csv() {
      const out = [columns.map(csvField).join(',')]
      for (const line of csvRows()) out.push(line)
      return out.join('\r\n')
    },
  }
}

export function columnsTable(spec: ChartSpec, cols: ColumnsData): TableModel {
  const n = cols.x.length
  if (n === 0 || cols.y.length === 0) return empty(spec)
  const time = spec.x.type === 'time'
  const bucket = time ? columnsBucket(spec, cols) : null
  const xCell = (i: number) =>
    bucket ? formatBucket(cols.x[i]!, bucket) : compact(cols.x[i]!) || String(cols.x[i])
  const columns = [time ? 'Time (UTC)' : 'x', ...cols.keys]
  // the most recent rows for time axes, the first rows otherwise
  const from = time ? Math.max(0, n - MAX_TABLE_ROWS) : 0
  const to = Math.min(n, from + MAX_TABLE_ROWS)
  const rows: string[][] = []
  for (let i = from; i < to; i++) {
    rows.push([xCell(i), ...cols.y.map((y) => formatValue(y[i]!, spec.yFormat))])
  }
  return finish(spec, columns, n, rows, function* () {
    for (let i = 0; i < n; i++) {
      const x = time ? isoUtc(cols.x[i]!) : raw(cols.x[i]!)
      yield [csvField(x), ...cols.y.map((y) => raw(y[i]!))].join(',')
    }
  })
}

export function rectsTable(spec: ChartSpec, r: RectsData): TableModel {
  if (r.x0.length === 0) return empty(spec)
  const stacked = spec.kind === 'stacked_bar'
  const catAxis = spec.y.type === 'category' ? 'y' : spec.x.type === 'category' ? 'x' : null

  if (catAxis) {
    // Category, value (extent along the value axis, summed when a category has several rects)
    const sums = new Map<number, number>()
    for (let i = 0; i < r.x0.length; i++) {
      const idx = Math.round(
        catAxis === 'y' ? (r.y0[i]! + r.y1[i]!) / 2 : (r.x0[i]! + r.x1[i]!) / 2,
      )
      const v = catAxis === 'y' ? r.x1[i]! - r.x0[i]! : r.y1[i]! - r.y0[i]!
      sums.set(idx, (sums.get(idx) ?? 0) + v)
    }
    const order = [...sums.keys()].sort((a, b) => a - b)
    const label = (idx: number) => spec.categories?.[idx] ?? r.keys[idx] ?? String(idx)
    const rows = order
      .slice(0, MAX_TABLE_ROWS)
      .map((idx) => [label(idx), formatValue(sums.get(idx)!, spec.yFormat)])
    return finish(spec, ['Category', 'Value'], order.length, rows, function* () {
      for (const idx of order) yield `${csvField(label(idx))},${raw(sums.get(idx)!)}`
    })
  }

  // Bars over time: bucket, one column per key (y1 - y0), Total for stacked bars.
  const meta = rectsMeta(r, spec)
  const nk = r.keys.length
  const byBucket = new Map<number, { start: number; vals: number[] }>()
  for (let i = 0; i < r.x0.length; i++) {
    const lo = Math.min(r.x0[i]!, r.x1[i]!)
    const ord = bucketOrdinal((r.x0[i]! + r.x1[i]!) / 2, meta.minX0, meta.bucketMs)
    let b = byBucket.get(ord)
    if (!b) byBucket.set(ord, (b = { start: lo, vals: new Array<number>(nk).fill(NaN) }))
    if (lo < b.start) b.start = lo
    const s = r.series[i]!
    const v = r.y1[i]! - r.y0[i]!
    b.vals[s] = Number.isNaN(b.vals[s]!) ? v : b.vals[s]! + v
  }
  const order = [...byBucket.keys()].sort((a, b) => a - b)
  const columns = ['Time (UTC)', ...r.keys, ...(stacked ? ['Total'] : [])]
  const total = (vals: number[]) => vals.reduce((t, v) => (Number.isNaN(v) ? t : t + v), 0)
  const from = Math.max(0, order.length - MAX_TABLE_ROWS)
  const rows = order.slice(from).map((ord) => {
    const b = byBucket.get(ord)!
    return [
      formatBucket(b.start, meta.bucket),
      ...b.vals.map((v) => formatValue(v, spec.yFormat)),
      ...(stacked ? [formatValue(total(b.vals), spec.yFormat)] : []),
    ]
  })
  return finish(spec, columns, order.length, rows, function* () {
    for (const ord of order) {
      const b = byBucket.get(ord)!
      yield [
        csvField(isoUtc(floorBucket(b.start, meta.bucket))),
        ...b.vals.map((v) => raw(v)),
        ...(stacked ? [raw(total(b.vals))] : []),
      ].join(',')
    }
  })
}

export function buildTable(
  spec: ChartSpec,
  cols: ColumnsData | null,
  rects: RectsData | null,
): TableModel {
  if (rects) return rectsTable(spec, rects)
  if (cols) return columnsTable(spec, cols)
  return empty(spec)
}
