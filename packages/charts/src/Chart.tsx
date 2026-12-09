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
  Layout,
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
  onLayout: ChartProps['onLayout']
  describedBy: string | undefined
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
  applyHidden(): void
}

function makeCanvas(ariaLabel: string, describedBy?: string): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.setAttribute('role', 'img')
  c.setAttribute('aria-label', ariaLabel)
  if (describedBy) c.setAttribute('aria-describedby', describedBy)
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
  onLayout,
  describedBy,
  children,
  ref,
}: ChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const holderRef = useRef<HTMLDivElement>(null)
  const controller = useRef<Controller | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const latest = useRef<Latest>({
    spec,
    data,
    testPattern,
    onStatus,
    onRenderer,
    onLayout,
    describedBy,
  })
  const backendRef = useRef<BackendKind | null>(null)
  const highlightRef = useRef(-1)
  const hiddenRef = useRef<Uint8Array | null>(null)
  // currentColumns: the last `data` plus appended points (T26 reads it through ChartDataContext).
  const [store] = useState(() => new ColumnStore())

  useLayoutEffect(() => {
    latest.current = { spec, data, testPattern, onStatus, onRenderer, onLayout, describedBy }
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
      setHidden(mask) {
        hiddenRef.current = mask && mask.some((b) => b !== 0) ? mask : null
        controller.current?.applyHidden()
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
      // No GPU (or a crashed renderer): the overlay shows the data table instead, so no canvas stays in the DOM.
      if (s.status === 'no-gpu' || s.error === CRASHED) {
        canvas?.remove()
        canvas = null
        canvasRef.current = null
      }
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
    // onLayout: at most one call per animation frame, after any call that can change the layout.
    let layoutRaf = 0
    const notifyLayout = () => {
      if (layoutRaf || cancelled || !latest.current.onLayout) return
      layoutRaf = requestAnimationFrame(() => {
        layoutRaf = 0
        const r = renderer
        if (cancelled || !r || isPoisoned() || !latest.current.onLayout) return
        try {
          let layout: Layout | null = null
          callWasm(() => {
            layout = r.layout()
          })
          if (layout) latest.current.onLayout(layout)
        } catch {
          // a poisoned module is reported by the next safe() call
        }
      })
    }
    /** Run a WASM call; returns false when it failed (poisoned or threw). */
    const safe = (fn: (r: RendererHandle) => void, layoutChanges = false): boolean => {
      const r = renderer
      if (!r || isPoisoned()) return false
      try {
        callWasm(() => fn(r))
        if (layoutChanges) notifyLayout()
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
          canvas = makeCanvas(latest.current.spec.ariaLabel, latest.current.describedBy)
          holder.appendChild(canvas)
          canvasRef.current = canvas
        }
        return canvas
      },
      replace() {
        const next = makeCanvas(latest.current.spec.ariaLabel, latest.current.describedBy)
        if (canvas) canvas.replaceWith(next)
        else holder.appendChild(next)
        canvas = next
        canvasRef.current = next
        return next
      },
    }

    const resize = () => {
      const rect = wrap.getBoundingClientRect()
      safe((r) => r.resize(rect.width, rect.height, window.devicePixelRatio || 1), true)
    }
    const applySpec = () => {
      safe((r) => r.set_spec(latest.current.spec), true)
    }
    const applyTestPattern = () => {
      safe((r) => r.set_test_pattern(latest.current.testPattern))
    }
    /** True once the current renderer holds the store's columns (so appends can go over as `append_columns`). */
    let rustHasColumns = false
    let rustHasRects = false
    let rustHidden = false
    const applyRects = () => {
      const rects = store.getRects()
      if (!rects) {
        if (rustHasRects) safe((r) => r.clear_rects(), true)
        rustHasRects = false
        return
      }
      rustHasRects = safe(
        (r) =>
          r.set_rects(
            rects.x0,
            rects.x1,
            rects.y0,
            rects.y1,
            rects.color,
            rects.series,
            rects.keys.length,
          ),
        true,
      )
    }
    const applyData = () => {
      applyRects()
      const cols = store.get()
      if (!cols) {
        if (rustHasColumns) safe((r) => r.clear_columns(), true)
        rustHasColumns = false
        return
      }
      const err = columnsShapeError(cols)
      if (err) {
        rustHasColumns = false
        emit({ status: 'error', backend: backendRef.current, error: err })
        return
      }
      rustHasColumns = safe((r) => r.set_columns(cols.x, cols.y, cols.colors), true)
      // Rust resets the hidden mask with new data; re-send the one the wrapper still holds (an append that created
      // the data).
      rustHidden = false
      if (hiddenRef.current) applyHidden()
    }
    const pushAppend = (x: Float64Array, y: Float32Array[]) => {
      if (!renderer) return // not ready / none / error: the store has the points, syncAll sends them later
      if (!rustHasColumns) return applyData()
      safe((r) => r.append_columns(x, y), true)
    }
    const applyHighlight = () => {
      safe((r) => r.set_highlight(highlightRef.current))
    }
    function applyHidden() {
      const mask = hiddenRef.current
      if (!mask && !rustHidden) return
      rustHidden = !!mask
      safe((r) => r.set_hidden(mask ?? new Uint8Array(0)), true)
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
      rustHidden = false
      applyHidden()
    }
    controller.current = {
      applySpec,
      applyTestPattern,
      applyData,
      pushAppend,
      applyHighlight,
      applyHidden,
    }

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
    if (describedBy) canvasRef.current?.setAttribute('aria-describedby', describedBy)
    else canvasRef.current?.removeAttribute('aria-describedby')
  }, [describedBy])

  useEffect(() => {
    controller.current?.applyTestPattern()
  }, [testPattern])

  // A new `data` identity replaces everything (appended points are discarded) and sends one set_columns.
  // `rects` data (T25) goes through `set_rects` the same way. The spec is re-sent first: Rust validates the rects
  // against the spec's kind and axes, and the spec effect below runs after this one.
  useLayoutEffect(() => {
    hiddenRef.current = null // a new data identity shows every series again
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
