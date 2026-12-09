import { describe, expect, it, vi } from 'vitest'
import { ColumnStore, columnsShapeError } from './columns'
import type { ColumnsData } from './types'

function cols(n: number, series = 1, x0 = 0): ColumnsData {
  return {
    shape: 'columns',
    x: Float64Array.from({ length: n }, (_, i) => x0 + i),
    y: Array.from({ length: series }, (_, s) => Float32Array.from({ length: n }, (_, i) => i + s)),
    keys: Array.from({ length: series }, (_, s) => `k${s}`),
    colors: new Uint32Array(series).fill(0xff0000ff),
  }
}

describe('ColumnStore', () => {
  it('is empty until data arrives, then mirrors the data prop', () => {
    const s = new ColumnStore()
    expect(s.get()).toBeNull()
    const d = cols(3, 2)
    s.replace(d)
    expect(s.get()!.x).toEqual(d.x)
    expect(s.get()!.keys).toEqual(['k0', 'k1'])
    s.replace(null)
    expect(s.get()).toBeNull()
  })

  it('appends without touching the caller arrays and notifies subscribers', () => {
    const s = new ColumnStore()
    const d = cols(3)
    s.replace(d)
    const cb = vi.fn()
    s.subscribe(cb)
    s.append(Float64Array.of(3, 4), [Float32Array.of(9, 8)])
    expect(cb).toHaveBeenCalledTimes(1)
    const g = s.get()!
    expect(Array.from(g.x)).toEqual([0, 1, 2, 3, 4])
    expect(Array.from(g.y[0]!)).toEqual([0, 1, 2, 9, 8])
    expect(d.x.length).toBe(3) // the caller's arrays are unchanged
    expect(Array.from(d.y[0]!)).toEqual([0, 1, 2])
  })

  it('a new data identity replaces appended points', () => {
    const s = new ColumnStore()
    s.replace(cols(2))
    s.append(Float64Array.of(2), [Float32Array.of(5)])
    s.replace(cols(2))
    expect(s.get()!.x.length).toBe(2)
  })

  it('creates the data from the first append when there is none', () => {
    const s = new ColumnStore()
    s.append(Float64Array.of(10, 11), [Float32Array.of(1, 2), Float32Array.of(3, 4)])
    const g = s.get()!
    expect(g.y.length).toBe(2)
    expect(g.keys).toEqual(['0', '1'])
    expect(g.colors.length).toBe(2)
    expect(Array.from(g.x)).toEqual([10, 11])
  })

  it('throws the Rust error strings and changes nothing', () => {
    const s = new ColumnStore()
    expect(() => s.append(Float64Array.of(1), [])).toThrow('append: no columns set')
    s.replace(cols(3))
    const len = () => s.get()!.x.length
    expect(() => s.append(Float64Array.of(5), [Float32Array.of(1), Float32Array.of(1)])).toThrow(
      'append: series count mismatch',
    )
    expect(() => s.append(Float64Array.of(5, 6), [Float32Array.of(1)])).toThrow(
      'append: y[0] length != x length',
    )
    expect(() => s.append(Float64Array.of(1), [Float32Array.of(1)])).toThrow(
      'append: x before last point',
    )
    expect(() => s.append(Float64Array.of(5, 4), [Float32Array.of(1, 1)])).toThrow(
      'append: x not sorted at index 1',
    )
    expect(len()).toBe(3)
    // a zero-length append is fine and does not notify
    const cb = vi.fn()
    s.subscribe(cb)
    s.append(new Float64Array(0), [new Float32Array(0)])
    expect(cb).not.toHaveBeenCalled()
  })

  it('compacts to the x window like Rust: lead-in point kept, origin of the data moves', () => {
    const s = new ColumnStore()
    s.replace(cols(10, 1, 1000))
    expect(s.compact(undefined)).toBe(false)
    expect(s.compact(100)).toBe(false)
    expect(s.compact(3)).toBe(true)
    expect(Array.from(s.get()!.x)).toEqual([1005, 1006, 1007, 1008, 1009])
    expect(Array.from(s.get()!.y[0]!)).toEqual([5, 6, 7, 8, 9])
    // exactly half before the lower end: not more than half
    const t = new ColumnStore()
    t.replace(cols(4))
    expect(t.compact(1)).toBe(false)
  })

  it('append applies the window', () => {
    const s = new ColumnStore()
    s.replace(cols(10))
    s.append(Float64Array.of(10), [Float32Array.of(0)], 3)
    expect(Array.from(s.get()!.x)).toEqual([6, 7, 8, 9, 10])
  })

  it('amortises appends (capacity doubling) and keeps views consistent', () => {
    const s = new ColumnStore()
    s.replace(cols(1))
    for (let i = 1; i < 1000; i++) s.append(Float64Array.of(i), [Float32Array.of(i)])
    const g = s.get()!
    expect(g.x.length).toBe(1000)
    expect(g.x[999]).toBe(999)
    expect(g.y[0]![999]).toBe(999)
  })
})

describe('columnsShapeError', () => {
  it('requires keys and colors per series', () => {
    const d = cols(2, 2)
    expect(columnsShapeError(d)).toBeNull()
    expect(columnsShapeError({ ...d, keys: ['a'] })).toBe('columns: y/keys/colors length mismatch')
    expect(columnsShapeError({ ...d, colors: new Uint32Array(1) })).toBe(
      'columns: y/keys/colors length mismatch',
    )
  })
})
