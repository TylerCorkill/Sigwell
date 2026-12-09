import { useEffect, useLayoutEffect, useRef } from 'react'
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
  ChartData,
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
}: ChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const holderRef = useRef<HTMLDivElement>(null)
  const controller = useRef<Controller | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const latest = useRef<Latest>({ spec, data, testPattern, onStatus, onRenderer })

  useLayoutEffect(() => {
    latest.current = { spec, data, testPattern, onStatus, onRenderer }
  })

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
            backend: null,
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
    /** Push everything the renderer needs (also after replacing it). */
    const syncAll = () => {
      resize()
      applySpec()
      applyTestPattern()
      // T24/T25 add set_data here.
    }
    controller.current = { applySpec, applyTestPattern }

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
  }, [forceBackend])

  useEffect(() => {
    controller.current?.applySpec()
    canvasRef.current?.setAttribute('aria-label', spec.ariaLabel)
  }, [spec])

  useEffect(() => {
    controller.current?.applyTestPattern()
  }, [testPattern])

  // `data` changes are forwarded to Rust by T24/T25 (set_data does not exist yet).

  return (
    <div ref={wrapRef} style={{ position: 'relative', width: '100%', height }}>
      <div ref={holderRef} style={{ position: 'absolute', inset: 0 }} />
      {children !== undefined && children !== null ? (
        <div style={{ position: 'absolute', inset: 0 }}>{children}</div>
      ) : null}
    </div>
  )
}
