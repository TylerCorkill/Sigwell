// Demo section for primitive R (T25): bars and stacked bars. Test hooks: `#bars-<name>` buttons, `#bars-highlight`,
// `#bars-label[data-section|data-status|data-backend]`, `#bars-result`, `window.__demo.showBars`.

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  barsFromSeries,
  topNBars,
  type ChartData,
  type ChartHandle,
  type ChartSpec,
  type ChartStatusEvent,
  type RendererHandle,
} from '../src/index'
import { DemoChart } from './overlay-mode'

export type BarsSectionName = 'stacked' | 'grouped' | 'topn' | 'thin' | 'stress'
type ActiveName = BarsSectionName | 'custom'
export const BARS_SECTIONS: Array<{ name: BarsSectionName; label: string }> = [
  { name: 'stacked', label: 'Stacked daily' },
  { name: 'grouped', label: 'Grouped' },
  { name: 'topn', label: 'Top-N horizontal' },
  { name: 'thin', label: '90 bars in 900 px' },
  { name: 'stress', label: 'Stress' },
]

const DAY = 86_400_000
const PALETTE: Record<string, string> = {
  signup: '#257de0',
  purchase: '#f47230',
  pageview: '#00b894',
  Other: '#9c9c9c',
}
const COUNTRIES = ['US', 'DE', 'GB', 'FR', 'IN', 'BR', 'JP', 'CA']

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

const colorFor = (key: string) => PALETTE[key] ?? '#9c9c9c'

function dayStarts(n: number): number[] {
  const today = Math.floor(Date.now() / DAY) * 86_400
  return Array.from({ length: n }, (_, i) => today - (n - 1 - i) * 86_400)
}

const timeSpec = (ariaLabel: string): ChartSpec => ({
  kind: 'bar',
  x: { type: 'time' },
  y: { type: 'linear' },
  ariaLabel,
})

interface Section {
  spec: ChartSpec
  data: ChartData | null
  width?: number
}

function build(name: ActiveName): Section | null {
  switch (name) {
    case 'custom':
      return null
    case 'stacked': {
      const r = rng(11)
      const t = dayStarts(30)
      const series = ['signup', 'purchase', 'pageview'].map((key, s) => ({
        key,
        data: t.map((_, i) => 20 + s * 15 + 10 * Math.sin(i / 3 + s) + r() * 12),
      }))
      return {
        spec: { ...timeSpec('Stacked daily bars: 3 series over 30 days'), kind: 'stacked_bar' },
        data: barsFromSeries({ timestamps: t, intervalMs: DAY, series, colorFor, mode: 'stacked' }),
      }
    }
    case 'grouped': {
      const r = rng(12)
      const t = dayStarts(12)
      const series = ['signup', 'purchase'].map((key, s) => ({
        key,
        data: t.map(() => 30 + s * 10 + r() * 40),
      }))
      return {
        spec: timeSpec('Grouped bars: 2 series over 12 days'),
        data: barsFromSeries({ timestamps: t, intervalMs: DAY, series, colorFor, mode: 'grouped' }),
      }
    }
    case 'topn': {
      const rows = [
        ...COUNTRIES.map((key, i) => ({ key, value: Math.round(1200 / (i + 1)) })),
        { key: 'Other', value: 140 },
      ]
      const { data, categories } = topNBars({ rows, colorFor })
      return {
        spec: {
          kind: 'bar',
          x: { type: 'linear' },
          y: { type: 'category' },
          categories,
          ariaLabel: 'Top countries by events',
        },
        data,
      }
    }
    case 'thin': {
      // 90 daily bars with gap 0.95 over 900 px: every bar is 0.5 px wide and must still show as 1 px.
      const r = rng(13)
      const t = dayStarts(90)
      return {
        spec: timeSpec('90 daily bars'),
        width: 900,
        data: barsFromSeries({
          timestamps: t,
          intervalMs: DAY,
          series: [{ key: 'pageview', data: t.map(() => 20 + r() * 80) }],
          colorFor,
          mode: 'stacked',
          gap: 0.95,
        }),
      }
    }
    case 'stress':
      // sent straight to the renderer (to time set_rects), not through the `data` prop
      return {
        spec: {
          kind: 'stacked_bar',
          x: { type: 'linear' },
          y: { type: 'linear' },
          ariaLabel: 'Stress: 10,000 rects',
        },
        data: null,
      }
  }
}

const N_BUCKETS = 1000
const STACK = 10

function stressRects() {
  const r = rng(14)
  const n = N_BUCKETS * STACK
  const x0 = new Float64Array(n)
  const x1 = new Float64Array(n)
  const y0 = new Float32Array(n)
  const y1 = new Float32Array(n)
  const color = new Uint32Array(n)
  const series = new Uint16Array(n)
  const palette = [0x257de0ff, 0xf47230ff, 0x00b894ff, 0x9c9c9cff]
  for (let b = 0; b < N_BUCKETS; b++) {
    let sum = 0
    for (let s = 0; s < STACK; s++) {
      const i = b * STACK + s
      const v = 1 + r() * 9
      x0[i] = b + 0.1
      x1[i] = b + 0.9
      y0[i] = sum
      y1[i] = sum + v
      sum += v
      color[i] = palette[s % palette.length]!
      series[i] = s
    }
  }
  return { x0, x1, y0, y1, color, series, nKeys: STACK }
}

export function BarsSection({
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
  const [highlight, setHighlight] = useState(false)
  const [result, setResult] = useState('')
  const [custom, setCustom] = useState<{ section: Section; w: number; h: number } | null>(null)
  const handle = useRef<ChartHandle>(null)
  const section = useMemo(
    () => (custom ? custom.section : name ? build(name) : null),
    [name, custom],
  )

  // Test hook: e2e mounts an arbitrary spec/data (the pixel tests use a 100 x 100 chart with no margins).
  useEffect(() => {
    window.__demo.showBars = (spec, data, w, h) => {
      setHighlight(false)
      setStatus({ status: 'loading', backend: null })
      setCustom({ section: { spec, data }, w, h })
      setName('custom')
    }
    return () => {
      delete window.__demo.showBars
    }
  }, [])

  // Highlight toggle: series 1 (`purchase`) stays full strength, the rest dim.
  // Never touches the renderer while off and unchanged: the Stress section awaits `debug_bench` (a borrowed `&self`
  // future on WebGPU), and any other call into the renderer meanwhile would hit "recursive use of an object".
  const highlighted = useRef(false)
  useEffect(() => {
    if (status.status !== 'ready' || (!highlight && !highlighted.current)) return
    handle.current?.highlight(highlight ? 1 : null)
    highlighted.current = highlight
  }, [highlight, status.status, section])

  const runStress = async () => {
    const r = getRenderer()
    if (!r) return
    setResult('running')
    // The wrapper's ResizeObserver fires once right after `ready`; let that `resize` call finish before `debug_bench`
    // takes its (async) borrow of the renderer on WebGPU.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const d = stressRects()
    const t0 = performance.now()
    r.set_rects(d.x0, d.x1, d.y0, d.y1, d.color, d.series, d.nKeys)
    const setMs = performance.now() - t0
    r.request_frame()
    const bench = r.debug_bench
      ? await r.debug_bench(Number(new URLSearchParams(location.search).get('bench') ?? 60))
      : NaN
    setResult(
      `set_rects ${setMs.toFixed(1)} ms; bench ${Number.isNaN(bench) ? 'n/a' : bench.toFixed(2)} ms/frame; ${N_BUCKETS * STACK} rects`,
    )
  }

  useEffect(() => {
    if (name === 'stress' && status.status === 'ready') void runStress()
  }, [name, status.status])

  return (
    <section id="bars-section">
      <h2>Bars (primitive R)</h2>
      {BARS_SECTIONS.map((s) => (
        <button
          key={s.name}
          id={`bars-${s.name}`}
          onClick={() => {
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
          id="bars-highlight"
          type="checkbox"
          checked={highlight}
          onChange={(e) => setHighlight(e.target.checked)}
        />{' '}
        highlight series 1
      </label>
      <p
        id="bars-label"
        data-section={name ?? ''}
        data-status={name ? status.status : 'idle'}
        data-backend={status.backend ?? ''}
      >
        {name
          ? `${name}: ${status.status}${status.error ? ` (${status.error})` : ''}`
          : 'pick a section'}
      </p>
      <p id="bars-result">{result}</p>
      {section && (
        <div
          id="bars-chart"
          style={{
            width: custom?.w ?? section.width ?? 480,
            maxWidth: custom || section.width ? undefined : '100%',
            border: '1px solid #e2e2dc',
          }}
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
