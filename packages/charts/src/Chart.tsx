import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ColumnStore, columnsShapeError } from './columns'
import { ChartDataContext } from './context'
import {
  callWasm,
  createRenderer,
  isPoisoned,
  loadCharts,
  onPoisoned,
  pickBackend,
  resolveForce,
  setBestBackend,
  type CanvasSource,
} from './loader'
import type {
  BackendKind,
  ChartData,
  ChartHandle,
  ChartProps,
  ChartSpec,
  ChartStatusEvent,
  RendererEvent,
  RendererHandle,
} from './types'

const CRASHED = 'renderer crashed'

interface Latest {
  spec: ChartSpec
  data: ChartData | null
  testPattern: boolean
  onStatus: ChartProps['onStatus']
  onRenderer: ChartProps['onRenderer']
}

/** Prop-driven updates the mount effect exposes to the prop effects. */
interface Controller {
  applySpec(): void
  applyTestPattern(): void
  /** Sends the wrapper's columns (`data` + appends) to Rust with one `set_columns`, or clears. */
  applyData(): void
  /** Forwards points that are already in the store. */
  pushAppend(x: Float64Array, y: Float32Array[]): void
  applyHighlight(): void
}

function makeCanvas(ariaLabel: string): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.setAttribute('role', 'img')
  c.setAttribute('aria-label', ariaLabel)
  c.style.display = 'block'
  c.style.width = '100%'
  c.style.height = '100%'
  return c
}

export function Chart({
  spec,
  data,
  height = 260,
  forceBackend,
  testPattern = false,
  onStatus,
  onRenderer,
  children,
  ref,
}: ChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const holderRef = useRef<HTMLDivElement>(null)
  const controller = useRef<Controller | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const latest = useRef<Latest>({ spec, data, testPattern, onStatus, onRenderer })
  const backendRef = useRef<BackendKind | null>(null)
  const highlightRef = useRef(-1)
  // currentColumns: the last `data` plus appended points (T26 reads it through ChartDataContext).
  const [store] = useState(() => new ColumnStore())

  useLayoutEffect(() => {
    latest.current = { spec, data, testPattern, onStatus, onRenderer }
  })

  const handle = useMemo<ChartHandle>(
    () => ({
      append(x, y) {
        try {
          store.append(x, y, latest.current.spec.x.window)
        } catch (e) {
          latest.current.onStatus?.({
            status: 'error',
            backend: backendRef.current,
            error: e instanceof Error ? e.message : String(e),
          })
          return
        }
        controller.current?.pushAppend(x, y)
      },
      highlight(series) {
        highlightRef.current = series === null ? -1 : series
        controller.current?.applyHighlight()
      },
    }),
    [store],
  )
  useImperativeHandle(ref, () => handle, [handle])

  // Mount: load WASM, pick a backend, wire observers. One canvas per mount: StrictMode's second
  // mount never shares a canvas with the first.
  useEffect(() => {
    const wrap = wrapRef.current
    const holder = holderRef.current
    if (!wrap || !holder) return

    let cancelled = false
    let renderer: RendererHandle | null = null
    let canvas: HTMLCanvasElement | null = null
    let ro: ResizeObserver | null = null

    const emit = (s: ChartStatusEvent) => {
      if (!cancelled) latest.current.onStatus?.(s)
    }
    const setRenderer = (r: RendererHandle | null) => {
      renderer = r
      latest.current.onRenderer?.(r)
    }
    const crashed = () => {
      // Poisoned: make no further WASM calls at all (not even destroy()).
      renderer = null
      emit({ status: 'error', backend: null, error: CRASHED })
    }
    /** Run a WASM call; returns false when it failed (poisoned or threw). */
    const safe = (fn: (r: RendererHandle) => void): boolean => {
      const r = renderer
      if (!r || isPoisoned()) return false
      try {
        callWasm(() => fn(r))
        return true
      } catch (e) {
        if (isPoisoned()) crashed()
        else
          emit({
            status: 'error',
            backend: backendRef.current,
            error: e instanceof Error ? e.message : String(e),
          })
        return false
      }
    }
    const destroyRenderer = () => {
      const r = renderer
      setRenderer(null)
      if (r && !isPoisoned()) {
        try {
          callWasm(() => r.destroy())
        } catch {
          // already poisoned or torn down
        }
      }
    }

    const canvases: CanvasSource = {
      current() {
        if (!canvas) {
          canvas = makeCanvas(latest.current.spec.ariaLabel)
          holder.appendChild(canvas)
          canvasRef.current = canvas
        }
        return canvas
      },
      replace() {
        const next = makeCanvas(latest.current.spec.ariaLabel)
        if (canvas) canvas.replaceWith(next)
        else holder.appendChild(next)
        canvas = next
        canvasRef.current = next
        return next
      },
    }

    const resize = () => {
      const rect = wrap.getBoundingClientRect()
      safe((r) => r.resize(rect.width, rect.height, window.devicePixelRatio || 1))
    }
    const applySpec = () => {
      safe((r) => r.set_spec(latest.current.spec))
    }
    const applyTestPattern = () => {
      safe((r) => r.set_test_pattern(latest.current.testPattern))
    }
    /** True once the current renderer holds the store's columns (so appends can go over as `append_columns`). */
    let rustHasColumns = false
    let rustHasRects = false
    const applyRects = () => {
      const rects = store.getRects()
      if (!rects) {
        if (rustHasRects) safe((r) => r.clear_rects())
        rustHasRects = false
        return
      }
      rustHasRects = safe((r) =>
        r.set_rects(
          rects.x0,
          rects.x1,
          rects.y0,
          rects.y1,
          rects.color,
          rects.series,
          rects.keys.length,
        ),
      )
    }
    const applyData = () => {
      applyRects()
      const cols = store.get()
      if (!cols) {
        if (rustHasColumns) safe((r) => r.clear_columns())
        rustHasColumns = false
        return
      }
      const err = columnsShapeError(cols)
      if (err) {
        rustHasColumns = false
        emit({ status: 'error', backend: backendRef.current, error: err })
        return
      }
      rustHasColumns = safe((r) => r.set_columns(cols.x, cols.y, cols.colors))
    }
    const pushAppend = (x: Float64Array, y: Float32Array[]) => {
      if (!renderer) return // not ready / none / error: the store has the points, syncAll sends them later
      if (!rustHasColumns) return applyData()
      safe((r) => r.append_columns(x, y))
    }
    const applyHighlight = () => {
      safe((r) => r.set_highlight(highlightRef.current))
    }
    /** Push everything the renderer needs (also after replacing it). */
    const syncAll = () => {
      resize()
      applySpec()
      applyTestPattern()
      rustHasColumns = false
      rustHasRects = false
      applyData()
      applyHighlight()
    }
    controller.current = { applySpec, applyTestPattern, applyData, pushAppend, applyHighlight }

    let dprCleanup: (() => void) | null = null
    const watchDpr = () => {
      dprCleanup?.()
      dprCleanup = null
      if (typeof matchMedia !== 'function') return
      const q = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`)
      const onChange = () => {
        if (cancelled) return
        resize()
        watchDpr()
      }
      q.addEventListener('change', onChange, { once: true })
      dprCleanup = () => q.removeEventListener('change', onChange)
    }

    const handleFatal = async (backend: RendererEvent['backend']) => {
      if (cancelled) return
      destroyRenderer()
      backendRef.current = null
      if (backend === 'webgl2') {
        // No restore within 5 s: show the table. The cache is left alone.
        emit({ status: 'no-gpu', backend: 'none' })
        return
      }
      emit({ status: 'loading', backend: null })
      setBestBackend('webgl2')
      const next = canvases.replace()
      const r = await createRenderer(next, 'webgl2', onEvent)
      if (cancelled) {
        if ('renderer' in r && !isPoisoned()) {
          try {
            callWasm(() => r.renderer.destroy())
          } catch {
            // ignore
          }
        }
        return
      }
      if ('renderer' in r) {
        setRenderer(r.renderer)
        backendRef.current = 'webgl2'
        syncAll()
        emit({ status: 'ready', backend: 'webgl2' })
      } else if (isPoisoned()) {
        crashed()
      } else {
        emit({ status: 'no-gpu', backend: 'none' })
      }
    }

    function onEvent(e: RendererEvent) {
      if (cancelled || isPoisoned()) return
      if (e.type === 'fatal-lost') void handleFatal(e.backend)
      // 'recovered': Rust already redrew; status stays 'ready'.
    }

    const offPoison = onPoisoned(() => {
      if (!cancelled) crashed()
    })

    void (async () => {
      emit({ status: 'loading', backend: null })
      if (isPoisoned()) return crashed()
      try {
        await loadCharts()
      } catch (e) {
        emit({ status: 'error', backend: null, error: e instanceof Error ? e.message : String(e) })
        return
      }
      if (cancelled) return
      if (isPoisoned()) return crashed()

      const force = resolveForce(window.location.search, forceBackend)
      const res = await pickBackend(canvases, force, onEvent, () => cancelled)
      if (cancelled) {
        // Created while unmounting: destroy immediately, emit nothing.
        if (res.renderer && !isPoisoned()) {
          try {
            callWasm(() => res.renderer!.destroy())
          } catch {
            // ignore
          }
        }
        return
      }
      if (isPoisoned()) return crashed()
      if (!res.renderer) {
        emit({ status: 'no-gpu', backend: 'none', ...(res.error ? { error: res.error } : {}) })
        return
      }
      setRenderer(res.renderer)
      backendRef.current = res.backend
      syncAll()
      if (typeof ResizeObserver === 'function') {
        ro = new ResizeObserver(resize)
        ro.observe(wrap)
      }
      watchDpr()
      emit({ status: 'ready', backend: res.backend as 'webgpu' | 'webgl2' })
    })()

    return () => {
      cancelled = true
      controller.current = null
      offPoison()
      ro?.disconnect()
      dprCleanup?.()
      if (renderer && !isPoisoned()) {
        try {
          callWasm(() => renderer!.destroy())
        } catch {
          // ignore
        }
      }
      renderer = null
      latest.current.onRenderer?.(null)
      canvas?.remove()
      canvasRef.current = null
    }
  }, [forceBackend, store])

  useEffect(() => {
    store.compact(spec.x.window) // Rust compacts in set_spec by the same rule
    controller.current?.applySpec()
    canvasRef.current?.setAttribute('aria-label', spec.ariaLabel)
  }, [spec, store])

  useEffect(() => {
    controller.current?.applyTestPattern()
  }, [testPattern])

  // A new `data` identity replaces everything (appended points are discarded) and sends one set_columns.
  // `rects` data (T25) goes through `set_rects` the same way. The spec is re-sent first: Rust validates the rects
  // against the spec's kind and axes, and the spec effect below runs after this one.
  useLayoutEffect(() => {
    store.replace(data?.shape === 'columns' ? data : null)
    store.replaceRects(data?.shape === 'rects' ? data : null)
    controller.current?.applySpec()
    controller.current?.applyData()
  }, [data, store])

  return (
    <div ref={wrapRef} style={{ position: 'relative', width: '100%', height }}>
      <div ref={holderRef} style={{ position: 'absolute', inset: 0 }} />
      {children !== undefined && children !== null ? (
        <ChartDataContext value={store}>
          <div style={{ position: 'absolute', inset: 0 }}>{children}</div>
        </ChartDataContext>
      ) : null}
    </div>
  )
}
