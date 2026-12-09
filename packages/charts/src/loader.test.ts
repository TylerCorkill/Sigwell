import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __test,
  callWasm,
  getBestBackend,
  isPoisoned,
  loadCharts,
  onPoisoned,
  pickBackend,
  resolveForce,
  setBestBackend,
  setPanicReporter,
  type CanvasSource,
} from './loader'
import type { PanicReport, RendererHandle, WasmModule } from './types'

interface Fake {
  mod: WasmModule
  calls: string[]
  importCount: () => number
  renderer: RendererHandle
  reporter: () => ((e: PanicReport) => void) | null
}

/** Fake WASM module: `outcomes` maps a backend kind to 'ok' or the Rust error string. */
function fakeWasm(outcomes: Record<string, string>): Fake {
  const calls: string[] = []
  let reporter: ((e: PanicReport) => void) | null = null
  const renderer = { destroy: vi.fn() } as unknown as RendererHandle
  const mod = {
    default: vi.fn(async () => undefined),
    create_renderer: vi.fn(async (_c: HTMLCanvasElement, kind: string) => {
      calls.push(kind)
      const o = outcomes[kind] ?? 'ok'
      if (o === 'ok') return renderer
      throw o
    }),
    set_panic_reporter: vi.fn((cb: (e: PanicReport) => void) => {
      reporter = cb
    }),
  } as unknown as WasmModule
  let imports = 0
  __test.setImportWasm(async () => {
    imports++
    return mod
  })
  return { mod, calls, importCount: () => imports, renderer, reporter: () => reporter }
}

function canvases() {
  let n = 0
  const made: object[] = []
  const make = () => {
    const c = { id: ++n } as unknown as HTMLCanvasElement
    made.push(c)
    return c
  }
  let cur: HTMLCanvasElement | null = null
  const src: CanvasSource = {
    current: () => (cur ??= make()),
    replace: () => (cur = make()),
  }
  return { src, made }
}

const onEvent = () => {}

beforeEach(() => {
  __test.reset()
})

describe('resolveForce', () => {
  it('URL query wins over the prop', () => {
    expect(resolveForce('?renderer=webgl2', 'webgpu')).toBe('webgl2')
    expect(resolveForce('?renderer=none', undefined)).toBe('none')
  })
  it('falls back to the prop, ignores junk', () => {
    expect(resolveForce('', 'webgpu')).toBe('webgpu')
    expect(resolveForce('?renderer=metal', undefined)).toBeNull()
    expect(resolveForce('?x=1', undefined)).toBeNull()
  })
})

describe('pickBackend order and cache', () => {
  it('webgpu wins and is cached; the next pick tries only webgpu', async () => {
    const f = fakeWasm({})
    const c = canvases()
    const r = await pickBackend(c.src, null, onEvent)
    expect(r.backend).toBe('webgpu')
    expect(f.calls).toEqual(['webgpu'])
    expect(getBestBackend()).toBe('webgpu')
    await pickBackend(c.src, null, onEvent)
    expect(f.calls).toEqual(['webgpu', 'webgpu'])
  })

  it('webgpu failure replaces the canvas, falls back to webgl2 and caches it', async () => {
    const f = fakeWasm({ webgpu: 'webgpu-unavailable' })
    const c = canvases()
    const r = await pickBackend(c.src, null, onEvent)
    expect(r.backend).toBe('webgl2')
    expect(f.calls).toEqual(['webgpu', 'webgl2'])
    expect(c.made).toHaveLength(2) // fresh canvas for the second attempt
    expect(r.canvas).toBe(c.made[1])
    expect(getBestBackend()).toBe('webgl2')

    // second pick: cached, only webgl2, same canvas
    const c2 = canvases()
    await pickBackend(c2.src, null, onEvent)
    expect(f.calls).toEqual(['webgpu', 'webgl2', 'webgl2'])
    expect(c2.made).toHaveLength(1)
  })

  it('both fail: none, cached, later picks skip Rust', async () => {
    const f = fakeWasm({ webgpu: 'webgpu-unavailable', webgl2: 'webgl2-unavailable' })
    const r = await pickBackend(canvases().src, null, onEvent)
    expect(r.backend).toBe('none')
    expect(r.renderer).toBeNull()
    expect(r.error).toBeUndefined()
    expect(getBestBackend()).toBe('none')
    expect(f.calls).toEqual(['webgpu', 'webgl2'])
    const again = await pickBackend(canvases().src, null, onEvent)
    expect(again.backend).toBe('none')
    expect(f.calls).toEqual(['webgpu', 'webgl2'])
  })

  it('a cached kind that fails now clears the cache and runs the full order on a fresh canvas', async () => {
    const f = fakeWasm({ webgl2: 'webgl2-unavailable' })
    setBestBackend('webgl2')
    const c = canvases()
    const r = await pickBackend(c.src, null, onEvent)
    expect(f.calls).toEqual(['webgl2', 'webgpu'])
    expect(r.backend).toBe('webgpu')
    expect(c.made).toHaveLength(2)
    expect(getBestBackend()).toBe('webgpu')
  })

  it('stops between attempts when cancelled', async () => {
    const f = fakeWasm({ webgpu: 'webgpu-context-failed' })
    const r = await pickBackend(canvases().src, null, onEvent, () => true)
    expect(f.calls).toEqual([])
    expect(r.renderer).toBeNull()
  })
})

describe('forced backend', () => {
  it('?renderer=none skips Rust entirely (no import, no cache)', async () => {
    const f = fakeWasm({})
    const r = await pickBackend(canvases().src, 'none', onEvent)
    expect(r).toMatchObject({ backend: 'none', renderer: null })
    expect(f.importCount()).toBe(0)
    expect(getBestBackend()).toBeNull()
  })

  it('a failing forced backend does not fall back and reports the Rust error', async () => {
    const f = fakeWasm({ webgpu: 'webgpu-unavailable' })
    const r = await pickBackend(canvases().src, 'webgpu', onEvent)
    expect(f.calls).toEqual(['webgpu'])
    expect(r).toMatchObject({ backend: 'none', renderer: null, error: 'webgpu-unavailable' })
  })

  it('neither reads nor writes the cache', async () => {
    const f = fakeWasm({})
    setBestBackend('webgl2')
    const r = await pickBackend(canvases().src, 'webgpu', onEvent)
    expect(r.backend).toBe('webgpu')
    expect(f.calls).toEqual(['webgpu']) // cached webgl2 ignored
    expect(getBestBackend()).toBe('webgl2') // and untouched

    __test.reset()
    fakeWasm({})
    await pickBackend(canvases().src, 'webgl2', onEvent)
    expect(getBestBackend()).toBeNull()
  })
})

describe('loadCharts', () => {
  it('imports and inits once per page, and retries after a failed load', async () => {
    const f = fakeWasm({})
    const [a, b] = await Promise.all([loadCharts(), loadCharts()])
    expect(a).toBe(b)
    expect(f.importCount()).toBe(1)
    expect(f.mod.default).toHaveBeenCalledTimes(1)

    __test.reset()
    let n = 0
    __test.setImportWasm(async () => {
      if (n++ === 0) throw new Error('network')
      return f.mod
    })
    await expect(loadCharts()).rejects.toThrow('network')
    await expect(loadCharts()).resolves.toBe(f.mod)
  })
})

describe('panic poisoning', () => {
  it('the Rust panic reporter poisons the loader and forwards to the registered reporter', async () => {
    const f = fakeWasm({})
    const seen: PanicReport[] = []
    setPanicReporter((e) => seen.push(e))
    const poisoned = vi.fn()
    onPoisoned(poisoned)
    await loadCharts()
    expect(isPoisoned()).toBe(false)
    f.reporter()!({ message: 'boom', location: 'lib.rs:1:1' })
    expect(isPoisoned()).toBe(true)
    expect(poisoned).toHaveBeenCalledTimes(1)
    expect(seen).toEqual([{ message: 'boom', location: 'lib.rs:1:1' }])
  })

  it('a WebAssembly.RuntimeError from any call poisons; other errors do not', () => {
    expect(() =>
      callWasm(() => {
        throw new Error('plain')
      }),
    ).toThrow('plain')
    expect(isPoisoned()).toBe(false)
    expect(() =>
      callWasm(() => {
        throw new WebAssembly.RuntimeError('unreachable')
      }),
    ).toThrow('unreachable')
    expect(isPoisoned()).toBe(true)
    // once poisoned there are no further calls into WASM at all
    const fn = vi.fn()
    expect(() => callWasm(fn)).toThrow('renderer crashed')
    expect(fn).not.toHaveBeenCalled()
  })

  it('pickBackend returns immediately when poisoned', async () => {
    const f = fakeWasm({})
    await loadCharts()
    f.reporter()!({ message: 'x', location: '' })
    const r = await pickBackend(canvases().src, null, onEvent)
    expect(r).toMatchObject({ backend: 'none', error: 'renderer crashed' })
    expect(f.calls).toEqual([])
  })
})
