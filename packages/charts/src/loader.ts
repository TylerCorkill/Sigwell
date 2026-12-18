// Lazy WASM init (one shared promise per page), panic poisoning and backend selection.
// WASM is never loaded on pages without a chart: nothing here runs until loadCharts() is called.

import type { BackendKind, PanicReport, RendererEvent, RendererHandle, WasmModule } from './types'

// ---- state (module level, lives until page reload) -----------------------------

let wasmPromise: Promise<WasmModule> | null = null
let poisoned = false
let userReporter: ((e: PanicReport) => void) | null = null
const poisonListeners = new Set<() => void>()
/** Winner of the last unforced backend selection. `'none'` is cached too. */
let bestBackend: BackendKind | null = null

/** Replaced by tests, which mock the WASM module. */
let importWasm = async (): Promise<WasmModule> => {
  // pkg/ is produced by `build:wasm`; it does not exist yet when `typecheck` runs on a clean clone.
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore TS2307 when pkg/ has not been built
  const mod = await import('../pkg/sigwell_charts.js')
  return mod as unknown as WasmModule
}

// ---- loading ------------------------------------------------------------------------

export function loadCharts(): Promise<WasmModule> {
  wasmPromise ??= (async () => {
    const mod = await importWasm()
    await mod.default()
    mod.set_panic_reporter((e) => {
      // With panic = "abort" the instance is dead after a panic.
      poison()
      try {
        userReporter?.(e)
      } catch {
        // a broken reporter must not hide the panic
      }
    })
    return mod
  })()
  // A failed load must not be cached forever (network blip): allow a retry on the next call.
  wasmPromise.catch(() => {
    wasmPromise = null
  })
  return wasmPromise
}

/** Starts loading the WASM (the dashboard may call this on route hover). */
export function preloadCharts(): void {
  loadCharts().catch(() => {})
}

/**
 * T08 calls `setPanicReporter(e => Sentry.captureException(...))`. This package has no Sentry dependency.
 */
export function setPanicReporter(cb: (e: PanicReport) => void): void {
  userReporter = cb
}

// ---- poisoning ---------------------------------------------------------------------------

export function isPoisoned(): boolean {
  return poisoned
}

export function poison(): void {
  if (poisoned) return
  poisoned = true
  for (const l of [...poisonListeners]) {
    try {
      l()
    } catch {
      // ignore
    }
  }
}

export function onPoisoned(cb: () => void): () => void {
  poisonListeners.add(cb)
  return () => poisonListeners.delete(cb)
}

function isRuntimeError(e: unknown): boolean {
  return typeof WebAssembly !== 'undefined' && e instanceof WebAssembly.RuntimeError
}

/** Wraps a call into WASM: a `WebAssembly.RuntimeError` poisons the loader. */
export function callWasm<T>(fn: () => T): T {
  if (poisoned) throw new Error('renderer crashed')
  try {
    return fn()
  } catch (e) {
    if (isRuntimeError(e)) poison()
    throw e
  }
}

// ---- backend selection ---------------------------------------------------------------------

export interface CanvasSource {
  /** The canvas to try first (created on demand). */
  current(): HTMLCanvasElement
  /** Replace the canvas with a fresh element and return it. */
  replace(): HTMLCanvasElement
}

export interface PickResult {
  backend: BackendKind
  renderer: RendererHandle | null
  canvas: HTMLCanvasElement | null
  /** Set when a forced backend failed (the Rust error string). */
  error?: string
}

export function parseBackend(v: string | null | undefined): BackendKind | null {
  return v === 'webgpu' || v === 'webgl2' || v === 'none' ? v : null
}

/** `?renderer=webgpu|webgl2|none` wins over the `forceBackend` prop. */
export function resolveForce(search: string, prop: BackendKind | undefined): BackendKind | null {
  return parseBackend(new URLSearchParams(search).get('renderer')) ?? prop ?? null
}

export function getBestBackend(): BackendKind | null {
  return bestBackend
}

export function setBestBackend(kind: BackendKind | null): void {
  bestBackend = kind
}

function errorText(e: unknown): string {
  if (typeof e === 'string') return e
  if (e instanceof Error) return e.message
  return String(e)
}

type Attempt = { renderer: RendererHandle } | { error: string }

async function attempt(
  wasm: WasmModule,
  canvas: HTMLCanvasElement,
  kind: 'webgpu' | 'webgl2',
  onEvent: (e: RendererEvent) => void,
): Promise<Attempt> {
  try {
    return { renderer: await wasm.create_renderer(canvas, kind, onEvent) }
  } catch (e) {
    if (isRuntimeError(e)) poison()
    return { error: errorText(e) }
  }
}

/** Try exactly one kind of backend, used by `pickBackend` and by the fatal-lost fallback in the wrapper. */
export async function createRenderer(
  canvas: HTMLCanvasElement,
  kind: 'webgpu' | 'webgl2',
  onEvent: (e: RendererEvent) => void,
): Promise<Attempt> {
  const wasm = await loadCharts()
  return attempt(wasm, canvas, kind, onEvent)
}

/**
 * Rust tries exactly one backend per call; this function owns the order and the cache.
 * 1. forced (URL `?renderer=` or prop): try only that, never touch the cache.
 * 2. cached `bestBackend`: try only that; if it fails now, clear the cache and run 3.
 * 3. webgpu, then (on any error, on a fresh canvas) webgl2, then none. Store the winner.
 */
export async function pickBackend(
  canvases: CanvasSource,
  force: BackendKind | null,
  onEvent: (e: RendererEvent) => void,
  isCancelled: () => boolean = () => false,
): Promise<PickResult> {
  const none = (error?: string): PickResult => ({
    backend: 'none',
    renderer: null,
    canvas: null,
    ...(error === undefined ? {} : { error }),
  })
  if (poisoned) return none('renderer crashed')
  if (force === 'none') return none()

  const wasm = await loadCharts()
  if (isCancelled()) return none('cancelled')

  const win = async (
    kind: 'webgpu' | 'webgl2',
    canvas: HTMLCanvasElement,
  ): Promise<{ result: PickResult } | { error: string }> => {
    const r = await attempt(wasm, canvas, kind, onEvent)
    return 'renderer' in r ? { result: { backend: kind, renderer: r.renderer, canvas } } : r
  }

  // 1. forced: no fallback, no cache
  if (force) {
    const r = await win(force, canvases.current())
    return 'result' in r ? r.result : none(r.error)
  }

  // 2. cached
  if (bestBackend === 'none') return none()
  if (bestBackend) {
    const r = await win(bestBackend, canvases.current())
    if ('result' in r) return r.result
    bestBackend = null
    if (isCancelled() || poisoned) return none(poisoned ? 'renderer crashed' : 'cancelled')
    canvases.replace() // the failed attempt may have touched the canvas
  }

  // 3. webgpu -> webgl2 -> none
  const gpu = await win('webgpu', canvases.current())
  if ('result' in gpu) {
    bestBackend = 'webgpu'
    return gpu.result
  }
  if (isCancelled() || poisoned) return none(poisoned ? 'renderer crashed' : 'cancelled')
  const gl = await win('webgl2', canvases.replace())
  if ('result' in gl) {
    bestBackend = 'webgl2'
    return gl.result
  }
  if (!poisoned) bestBackend = 'none'
  return none()
}

// ---- test hooks ---------------------------------------------------------------------------------

export const __test = {
  setImportWasm(fn: () => Promise<WasmModule>): void {
    importWasm = fn
  },
  reset(): void {
    wasmPromise = null
    poisoned = false
    userReporter = null
    bestBackend = null
    poisonListeners.clear()
  },
}
