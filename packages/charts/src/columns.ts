// The wrapper's own copy of the chart data (T24): the last `data` prop plus every appended point, trimmed to the
// x window exactly like Rust compacts. T26's hidden table and tooltip read it (through `ChartDataContext`), never Rust.
// Pure TypeScript, no DOM: unit tested with Vitest.

import type { ChartDataStore, ColumnsData, RectsData } from './types'

export const MAX_POINTS = 1_000_000
const MAX_SERIES = 32

/** Shape errors the wrapper can report without asking Rust (same strings as the Rust side). */
export function columnsShapeError(d: ColumnsData): string | null {
  if (d.y.length !== d.keys.length || d.y.length !== d.colors.length)
    return 'columns: y/keys/colors length mismatch'
  return null
}

export class ColumnStore implements ChartDataStore {
  // Capacity-backed storage: `n` points are valid, the rest is spare room for appends.
  private x: Float64Array = new Float64Array(0)
  private y: Float32Array[] = []
  private keys: string[] = []
  private colors: Uint32Array = new Uint32Array(0)
  private n = 0
  private active = false
  private view: ColumnsData | null = null
  private rects: RectsData | null = null
  private readonly listeners = new Set<() => void>()

  get = (): ColumnsData | null => {
    if (!this.active) return null
    this.view ??= {
      shape: 'columns',
      x: this.x.subarray(0, this.n),
      y: this.y.map((a) => a.subarray(0, this.n)),
      keys: this.keys,
      colors: this.colors,
    }
    return this.view
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb)
    return () => this.listeners.delete(cb)
  }

  getRects = (): RectsData | null => this.rects

  /** Adopts a new `rects` data prop (or clears). Notifies subscribers. */
  replaceRects(data: RectsData | null): void {
    this.rects = data
    this.changed()
  }

  private changed(): void {
    this.view = null
    for (const l of [...this.listeners]) l()
  }

  /** Adopts a new `data` prop (or clears). The caller's arrays are never written to. */
  replace(data: ColumnsData | null): void {
    if (!data) {
      this.active = false
      this.x = new Float64Array(0)
      this.y = []
      this.keys = []
      this.colors = new Uint32Array(0)
      this.n = 0
    } else {
      this.active = true
      this.x = data.x
      this.y = data.y
      this.keys = data.keys
      this.colors = data.colors
      this.n = data.x.length
    }
    this.changed()
  }

  seriesCount(): number {
    return this.active ? this.y.length : 0
  }

  length(): number {
    return this.n
  }

  /**
   * Adds points. Throws `Error` with the `append: ...` strings of the Rust side; nothing is changed then. With no
   * data yet, creates it from the appended points (keys `"0"`, `"1"`..., a neutral grey for every series).
   */
  append(x: Float64Array, y: Float32Array[], window?: number): void {
    const k = x.length
    if (this.active && y.length !== this.y.length) throw new Error('append: series count mismatch')
    for (let i = 0; i < y.length; i++) {
      if (y[i]!.length !== k) throw new Error(`append: y[${i}] length != x length`)
    }
    if (!this.active && (y.length === 0 || y.length > MAX_SERIES))
      throw new Error(y.length === 0 ? 'append: no columns set' : 'append: series count mismatch')
    if (this.active && this.n > 0 && k > 0 && x[0]! < this.x[this.n - 1]!)
      throw new Error('append: x before last point')
    for (let i = 1; i < k; i++) {
      if (!(x[i]! >= x[i - 1]!)) throw new Error(`append: x not sorted at index ${i}`)
    }
    if (this.n + k > MAX_POINTS) throw new Error('append: more than 1000000 points')
    if (k === 0) return

    if (!this.active) {
      this.active = true
      this.x = new Float64Array(0)
      this.y = y.map(() => new Float32Array(0))
      this.keys = y.map((_, i) => String(i))
      this.colors = new Uint32Array(y.length).fill(0x6b7280ff)
      this.n = 0
    }
    if (this.n + k > this.x.length) this.grow(this.n + k)
    this.x.set(x, this.n)
    for (let i = 0; i < y.length; i++) this.y[i]!.set(y[i]!, this.n)
    this.n += k
    this.compactInternal(window)
    this.changed()
  }

  /** Same rule as Rust (`LineData::compact`). Returns true when points were dropped. */
  compact(window: number | undefined): boolean {
    if (!this.compactInternal(window)) return false
    this.changed()
    return true
  }

  private grow(min: number): void {
    const cap = Math.max(16, 2 * this.x.length, min)
    const x = new Float64Array(cap)
    x.set(this.x.subarray(0, this.n))
    this.x = x
    this.y = this.y.map((a) => {
      const b = new Float32Array(cap)
      b.set(a.subarray(0, this.n))
      return b
    })
  }

  /**
   * If the window's lower end is above `x[0]` and more than half of the points lie before it, drop them, keeping one
   * lead-in point so the segment entering the window is still drawn.
   */
  private compactInternal(window: number | undefined): boolean {
    if (window === undefined || !this.active || this.n === 0) return false
    const lo = this.x[this.n - 1]! - window
    if (!(lo > this.x[0]!)) return false
    // first index with x >= lo (binary search)
    let a = 0
    let b = this.n
    while (a < b) {
      const mid = (a + b) >>> 1
      if (this.x[mid]! < lo) a = mid + 1
      else b = mid
    }
    const before = a
    if (before * 2 <= this.n) return false
    const drop = before - 1
    if (drop <= 0) return false
    // Never write into a caller's arrays: copy into fresh storage.
    const keep = this.n - drop
    const x = new Float64Array(keep)
    x.set(this.x.subarray(drop, this.n))
    this.x = x
    this.y = this.y.map((arr) => {
      const c = new Float32Array(keep)
      c.set(arr.subarray(drop, drop + keep))
      return c
    })
    this.n = keep
    return true
  }
}
