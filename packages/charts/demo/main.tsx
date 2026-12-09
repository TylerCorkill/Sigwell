import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Chart,
  loadCharts,
  type ChartData,
  setPanicReporter,
  type ChartSpec,
  type ChartStatusEvent,
  type PanicReport,
  type RendererHandle,
} from '../src/index'
import { BarsSection } from './bars'
import { LineSection } from './line'

interface DemoApi {
  /** Every status emitted, in order: `{ chart, status, backend, error? }`. */
  statuses: Array<ChartStatusEvent & { chart: string }>
  renderers: Record<string, RendererHandle | null>
  panics: PanicReport[]
  framesDrawn: (chart?: string) => number | null
  layout: (chart?: string) => unknown
  /** Set by the Line section: mounts an arbitrary spec + data in its chart (e2e pixel tests). */
  showLine?: (spec: ChartSpec, data: ChartData | null, w: number, h: number) => void
  /** Set by the Bars section: same, for the bar pixel tests. */
  showBars?: (spec: ChartSpec, data: ChartData | null, w: number, h: number) => void
}

declare global {
  interface Window {
    __demo: DemoApi
    __chartsDebug?: { live_renderers: number; contexts_created: number; contexts_destroyed: number }
    __leakDone?: boolean
  }
}

const demo: DemoApi = {
  statuses: [],
  renderers: {},
  panics: [],
  framesDrawn: (chart = 'main') => demo.renderers[chart]?.frames_drawn() ?? null,
  layout: (chart = 'main') => demo.renderers[chart]?.layout() ?? null,
}
window.__demo = demo

setPanicReporter((e) => demo.panics.push(e))

const spec: ChartSpec = {
  kind: 'line',
  x: { type: 'time' },
  y: { type: 'linear' },
  ariaLabel: 'Renderer test pattern',
}

function useStatus(name: string) {
  const [s, setS] = useState<ChartStatusEvent>({ status: 'loading', backend: null })
  const onStatus = (e: ChartStatusEvent) => {
    demo.statuses.push({ chart: name, ...e })
    setS(e)
  }
  const onRenderer = (r: RendererHandle | null) => {
    demo.renderers[name] = r
  }
  return { s, onStatus, onRenderer }
}

// The extension object must be fetched before the context is lost: getExtension() returns null on a lost context.
let loseExt: WEBGL_lose_context | null = null
function loseCanvasContext(restore: boolean) {
  if (restore) {
    loseExt?.restoreContext()
    return
  }
  const c = document.querySelector<HTMLCanvasElement>('#chart-wrap canvas')
  loseExt = c?.getContext('webgl2')?.getExtension('WEBGL_lose_context') ?? null
  loseExt?.loseContext()
}

/** Mounts and unmounts 50 charts, one after another (leak check). */
async function mountUnmount50() {
  window.__leakDone = false
  for (let i = 0; i < 50; i++) {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    await new Promise<void>((resolve) => {
      root.render(
        <StrictMode>
          <div style={{ width: 200 }}>
            <Chart
              spec={spec}
              data={null}
              height={80}
              testPattern
              onStatus={(e) => e.status !== 'loading' && resolve()}
            />
          </div>
        </StrictMode>,
      )
    })
    root.unmount()
    host.remove()
  }
  const wasm = await loadCharts()
  window.__chartsDebug = wasm.debug_counters()
  window.__leakDone = true
}

/** `?leak=1`: don't mount the page's own charts, so the leak counters start and end at zero. */
const leakMode = new URLSearchParams(window.location.search).has('leak')

function App() {
  const main = useStatus('main')
  const small = useStatus('small')
  const line = useStatus('line')
  const bars = useStatus('bars')
  const [hasPanic, setHasPanic] = useState(false)
  useEffect(() => {
    void loadCharts().then((m) => setHasPanic(typeof m.__debug_panic === 'function'))
  }, [])

  return (
    <>
      <p id="backend-label" data-status={main.s.status} data-backend={main.s.backend ?? ''}>
        {main.s.status === 'ready' && `backend: ${main.s.backend}`}
        {main.s.status === 'loading' && 'backend: loading'}
        {main.s.status === 'no-gpu' &&
          `backend: none (no GPU)${main.s.error ? ` [${main.s.error}]` : ''}`}
        {main.s.status === 'error' && `error: ${main.s.error}`}
      </p>
      {!leakMode && (
        <>
          <div id="chart-wrap">
            <Chart
              spec={spec}
              data={null}
              testPattern
              onStatus={main.onStatus}
              onRenderer={main.onRenderer}
            />
          </div>
          <div id="chart-small">
            <Chart
              spec={{ ...spec, ariaLabel: 'Second chart' }}
              data={null}
              height={100}
              testPattern
              onStatus={small.onStatus}
              onRenderer={small.onRenderer}
            />
          </div>
          <p id="small-label" data-status={small.s.status}>
            second chart: {small.s.status}
          </p>
          <LineSection
            onStatus={line.onStatus}
            onRenderer={line.onRenderer}
            getRenderer={() => demo.renderers.line ?? null}
          />
          <BarsSection
            onStatus={bars.onStatus}
            onRenderer={bars.onRenderer}
            getRenderer={() => demo.renderers.bars ?? null}
          />
        </>
      )}
      <button id="mount50" onClick={() => void mountUnmount50()}>
        mount/unmount x50
      </button>
      <button id="lose" onClick={() => loseCanvasContext(false)}>
        lose context
      </button>
      <button id="restore" onClick={() => loseCanvasContext(true)}>
        restore context
      </button>
      {hasPanic && (
        <button
          id="panic"
          onClick={() => {
            void loadCharts().then((m) => {
              try {
                m.__debug_panic?.()
              } catch {
                // the trap surfaces as a WebAssembly.RuntimeError; the wrapper poisons itself
              }
            })
          }}
        >
          panic
        </button>
      )}
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
