// Demo section for primitive L (T24): line / area charts. Each primitive gets its own file (T25 adds bars.tsx);
// main.tsx only mounts the sections. Test hooks: `#line-<name>` buttons, `#line-label[data-status]`, `#line-result`.

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  loadCharts,
  type ChartData,
  type ChartHandle,
  type ChartSpec,
  type ChartStatusEvent,
  type RendererHandle,
} from '../src/index'
import { DemoChart, OVERLAY } from './overlay-mode'

export type LineSectionName = 'trend' | 'area' | 'gaps' | 'open' | 'stress' | 'log'
type ActiveName = LineSectionName | 'custom'
export const LINE_SECTIONS: Array<{ name: LineSectionName; label: string }> = [
  { name: 'trend', label: 'Trend' },
  { name: 'area', label: 'Area sparkline' },
  { name: 'gaps', label: 'Gaps' },
  { name: 'open', label: 'Open period' },
  { name: 'stress', label: 'Stress' },
  { name: 'log', label: 'Log' },
]

const DAY = 86_400_000
const ORANGE = 0xf47230ff
const GREEN = 0x00b894ff
const BLUE = 0x257de0ff

/** Deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function days(n: number): Float64Array {
  const today = Math.floor(Date.now() / DAY) * DAY
  return Float64Array.from({ length: n }, (_, i) => today - (n - 1 - i) * DAY)
}

const base = (kind: ChartSpec['kind'], ariaLabel: string): ChartSpec => ({
  kind,
  x: { type: 'time' },
  y: { type: 'linear' },
  ariaLabel,
})

interface Section {
  spec: ChartSpec
  data: ChartData | null
}

function build(name: ActiveName): Section | null {
  switch (name) {
    case 'custom':
      return null
    case 'trend': {
      const x = days(30)
      const r = rng(1)
      const a = Float32Array.from(x, (_, i) => 120 + 40 * Math.sin(i / 4) + r() * 20)
      const b = Float32Array.from(x, (_, i) => 70 + 25 * Math.cos(i / 5) + r() * 15)
      return {
        spec: base('line', 'Trend: two series over 30 days'),
        data: {
          shape: 'columns',
          x,
          y: [a, b],
          keys: ['signup', 'purchase'],
          colors: Uint32Array.of(ORANGE, GREEN),
        },
      }
    }
    case 'area': {
      const end = Math.floor(Date.now() / 1000) * 1000
      const x = Float64Array.from({ length: 900 }, (_, i) => end - (899 - i) * 1000)
      const r = rng(2)
      const y = Float32Array.from(x, (_, i) => 50 + 20 * Math.sin(i / 60) + r() * 6)
      return {
        spec: {
          ...base('area', 'Live sparkline: 15 minutes'),
          x: { type: 'time', window: 900_000 },
        },
        data: { shape: 'columns', x, y: [y], keys: ['events'], colors: Uint32Array.of(BLUE) },
      }
    }
    case 'gaps': {
      const x = days(30)
      const y = Float32Array.from(x, (_, i) => 40 + 15 * Math.sin(i / 3))
      for (let i = 10; i <= 14; i++) y[i] = NaN
      return {
        spec: base('line', 'Gaps: no value for 5 days'),
        data: { shape: 'columns', x, y: [y], keys: ['sessions'], colors: Uint32Array.of(ORANGE) },
      }
    }
    case 'open': {
      const x = days(14)
      const y = Float32Array.from(x, (_, i) => 80 + 20 * Math.sin(i / 2) + i)
      return {
        spec: { ...base('line', 'Open period: today is unfinished'), dashFromX: x[x.length - 1]! },
        data: { shape: 'columns', x, y: [y], keys: ['sessions'], colors: Uint32Array.of(ORANGE) },
      }
    }
    case 'log': {
      const x = Float64Array.from({ length: 30 }, (_, i) => i)
      const y = Float32Array.from(x, (_, i) => Math.pow(10, (i * 6) / 29))
      return {
        spec: { ...base('line', 'Log scale 1 to 1e6'), x: { type: 'linear' }, y: { type: 'log' } },
        data: { shape: 'columns', x, y: [y], keys: ['growth'], colors: Uint32Array.of(GREEN) },
      }
    }
    case 'stress':
      // The data is sent straight to the renderer (to time set_columns), not through the `data` prop.
      // `?overlay=1`: through the `data` prop instead, so the hidden table and Copy CSV have the 130,000 rows (T26).
      return {
        spec: base('line', 'Stress: 20 series x 130,000 points'),
        data: OVERLAY ? stressColumns() : null,
      }
  }
}

const N_STRESS = 130_000
const SERIES_STRESS = 20

function stressData() {
  const r = rng(4)
  const start = Date.now() - N_STRESS * 60_000
  const x = Float64Array.from({ length: N_STRESS }, (_, i) => start + i * 60_000)
  const y = Array.from({ length: SERIES_STRESS }, (_, s) =>
    Float32Array.from(
      { length: N_STRESS },
      (_, i) => 100 + s * 5 + 40 * Math.sin(i / (500 + s * 37)) + r() * 10,
    ),
  )
  const colors = Uint32Array.from({ length: SERIES_STRESS }, (_, s) => {
    const hue = (s * 137.5) % 360
    const c = (n: number) => Math.round(255 * (0.5 + 0.4 * Math.cos((hue + n) * (Math.PI / 180))))
    return ((c(0) << 24) | (c(240) << 16) | (c(120) << 8) | 0xff) >>> 0
  })
  const keys = y.map((_, s) => `series ${s}`)
  return { x, y, colors, keys }
}

function stressColumns(): ChartData {
  const d = stressData()
  return { shape: 'columns', x: d.x, y: d.y, keys: d.keys, colors: d.colors }
}

export function LineSection({
  onStatus,
  onRenderer,
  getRenderer,
}: {
  onStatus: (e: ChartStatusEvent) => void
  onRenderer: (r: RendererHandle | null) => void
  getRenderer: () => RendererHandle | null
}) {
  const [name, setName] = useState<ActiveName | null>(null)
  const [status, setStatus] = useState<ChartStatusEvent>({ status: 'loading', backend: null })
  const [live, setLive] = useState(false)
  const [result, setResult] = useState('')
  const [custom, setCustom] = useState<{ section: Section; w: number; h: number } | null>(null)
  const handle = useRef<ChartHandle>(null)
  const section = useMemo(
    () => (custom ? custom.section : name ? build(name) : null),
    [name, custom],
  )

  // Test hook: e2e mounts an arbitrary spec/data (the pixel tests use a 100 x 100 chart with no margins).
  useEffect(() => {
    window.__demo.showLine = (spec, data, w, h) => {
      setLive(false)
      setStatus({ status: 'loading', backend: null })
      setCustom({ section: { spec, data }, w, h })
      setName('custom')
    }
    return () => {
      delete window.__demo.showLine
    }
  }, [])

  // Live sparkline: one point per second through `ref.append`, from the demo's own setTimeout chain.
  useEffect(() => {
    if (!live || name !== 'area' || status.status !== 'ready') return
    const d = section?.data
    if (!d || d.shape !== 'columns') return
    let last = d.x[d.x.length - 1]!
    const r = rng(3)
    let t: ReturnType<typeof setTimeout> | undefined
    const tick = () => {
      last += 1000
      handle.current?.append(Float64Array.of(last), [Float32Array.of(50 + r() * 20)])
      t = setTimeout(tick, 1000)
    }
    t = setTimeout(tick, 1000)
    return () => clearTimeout(t)
  }, [live, name, status.status, section])

  const runStress = async () => {
    const r = getRenderer()
    if (!r) return
    setResult('running')
    const d = stressData()
    const t0 = performance.now()
    r.set_columns(d.x, d.y, d.colors)
    const setMs = performance.now() - t0
    r.request_frame()
    const bench = r.debug_bench
      ? await r.debug_bench(Number(new URLSearchParams(location.search).get('bench') ?? 60))
      : NaN
    const wasm = await loadCharts()
    const before = wasm.debug_counters().bytes_uploaded
    const t1 = performance.now()
    r.append_columns(
      Float64Array.of(d.x[N_STRESS - 1]! + 60_000),
      d.y.map(() => Float32Array.of(100)),
    )
    const appendMs = performance.now() - t1
    const bytes = wasm.debug_counters().bytes_uploaded - before
    setResult(
      `set_columns ${setMs.toFixed(1)} ms; bench ${Number.isNaN(bench) ? 'n/a' : bench.toFixed(2)} ms/frame; ` +
        `append ${appendMs.toFixed(2)} ms, ${bytes} bytes`,
    )
  }

  useEffect(() => {
    if (name === 'stress' && status.status === 'ready' && !OVERLAY) void runStress()
  }, [name, status.status])

  return (
    <section id="line-section">
      <h2>Line (primitive L)</h2>
      {LINE_SECTIONS.map((s) => (
        <button
          key={s.name}
          id={`line-${s.name}`}
          onClick={() => {
            setLive(false)
            setResult('')
            setStatus({ status: 'loading', backend: null })
            setCustom(null)
            setName(s.name)
          }}
        >
          {s.label}
        </button>
      ))}
      <label>
        <input
          id="line-live"
          type="checkbox"
          checked={live}
          disabled={name !== 'area'}
          onChange={(e) => setLive(e.target.checked)}
        />{' '}
        live
      </label>
      <p
        id="line-label"
        data-section={name ?? ''}
        data-status={name ? status.status : 'idle'}
        data-backend={status.backend ?? ''}
      >
        {name
          ? `${name}: ${status.status}${status.error ? ` (${status.error})` : ''}`
          : 'pick a section'}
      </p>
      <p id="line-result">{result}</p>
      {section && (
        <div
          id="line-chart"
          style={{ width: custom?.w ?? 480, maxWidth: '100%', border: '1px solid #e2e2dc' }}
        >
          <DemoChart
            key={`${name}${custom ? custom.w : ''}`}
            ref={handle}
            height={custom?.h}
            spec={section.spec}
            data={section.data}
            onStatus={(e) => {
              setStatus(e)
              onStatus(e)
            }}
            onRenderer={onRenderer}
          />
        </div>
      )}
    </section>
  )
}
