// T26 demo: one <ChartCard> per Chart kit state plus three cards with a pinned tooltip. Fixed data (seed 4) and a fixed
// "now" (2026-12-08T12:00:00Z) so the Playwright snapshots are stable. Charts are 360 x 260 px (the card adds its 20 px padding and 1 px border: 402 px wide).
// `document.body.dataset.ready = 'true'` once every card reached a final status and drew.

import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ChartCard,
  barsFromSeries,
  openPeriodStart,
  topNBars,
  type BackendKind,
  type ChartCardProps,
  type ChartData,
  type ChartSpec,
  type ChartStatusEvent,
} from '../src/index'

const NOW = Date.parse('2026-12-08T12:00:00Z')
const DAY = 86_400_000
const TODAY = Math.floor(NOW / DAY) * DAY

const BLUE = '#1757ac'
const ORANGE = '#c2551a'
const GREEN = '#007a51'
const PURPLE = '#6a4ce2'
const PALETTE: Record<string, string> = {
  signed_up: BLUE,
  onboarding_completed: ORANGE,
  first_event: GREEN,
  events: BLUE,
  Other: '#6b7280',
}
const colorFor = (key: string) => PALETTE[key] ?? PURPLE
const rgba = (hex: string) => ((parseInt(hex.slice(1), 16) << 8) | 0xff) >>> 0

/** Deterministic PRNG (mulberry32), seed 4. */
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

const dayMs = (n: number) => Float64Array.from({ length: n }, (_, i) => TODAY - (n - 1 - i) * DAY)
const spec = (
  kind: ChartSpec['kind'],
  ariaLabel: string,
  extra: Partial<ChartSpec> = {},
): ChartSpec => ({
  kind,
  x: { type: 'time', bucket: 'day' },
  y: { type: 'linear' },
  ariaLabel,
  ...extra,
})

function lineData(keys: string[], n: number, seed = 4): ChartData {
  const r = rng(seed)
  const x = dayMs(n)
  return {
    shape: 'columns',
    x,
    y: keys.map((_, s) =>
      Float32Array.from(x, (_, i) => 120 - s * 35 + 30 * Math.sin(i / 4 + s) + r() * 14),
    ),
    keys,
    colors: Uint32Array.from(keys.map((k) => rgba(colorFor(k)))),
  }
}

function barData(keys: string[], n: number, mode: 'grouped' | 'stacked', seed = 4): ChartData {
  const r = rng(seed)
  const timestamps = Array.from(dayMs(n), (t) => t / 1000)
  return barsFromSeries({
    timestamps,
    intervalMs: DAY,
    series: keys.map((key, s) => ({
      key,
      data: timestamps.map((_, i) => Math.round(40 + s * 12 + 18 * Math.sin(i / 3 + s) + r() * 20)),
    })),
    colorFor,
    mode,
  })
}

function areaData(): ChartData {
  const r = rng(4)
  const end = Math.floor(NOW / 1000) * 1000
  const x = Float64Array.from({ length: 900 }, (_, i) => end - (899 - i) * 1000)
  return {
    shape: 'columns',
    x,
    y: [Float32Array.from(x, (_, i) => 50 + 20 * Math.sin(i / 60) + r() * 6)],
    keys: ['events'],
    colors: Uint32Array.of(rgba(BLUE)),
  }
}

function topNData() {
  const rows = ['US', 'DE', 'GB', 'FR', 'IN', 'BR', 'Other'].map((key, i) => ({
    key,
    value: Math.round(24_000 / (i + 1.5)),
  }))
  return topNBars({ rows, colorFor })
}

const noop = () => {}
const keys2 = ['signed_up', 'onboarding_completed']
const keys3 = ['signed_up', 'onboarding_completed', 'first_event']
const top = topNData()

interface CardDef extends Omit<ChartCardProps, 'height'> {
  id: string
}

const cards: CardDef[] = [
  {
    id: 'loading',
    title: 'Events by day, last 14 days',
    subtitle: 'Daily totals · stacked by event',
    spec: spec('stacked_bar', 'Events by day, last 14 days, stacked by event'),
    data: barData(keys3, 14, 'stacked'),
    state: {
      kind: 'loading',
      progress: { filesDone: 12, filesTotal: 30, bytes: 1_400_000 },
    },
    footer: { engine: 'duckdb', latencyMs: 1210, cache: null, sampled: false },
  },
  {
    id: 'empty',
    title: 'Exports this month',
    subtitle: 'Daily totals · trend line',
    spec: spec('line', 'Exports per day, last 30 days'),
    data: null,
    state: {
      kind: 'empty',
      event: 'export_clicked',
      rangeLabel: 'the last 30 days',
      action: { label: 'Widen to 90 days', onPress: noop },
    },
    footer: { engine: 'ae', latencyMs: 212, cache: { hit: true, ageS: 12 }, sampled: false },
  },
  {
    id: 'sampled',
    title: 'Page views are up',
    subtitle: 'Daily totals, last 30 days',
    spec: spec('bar', 'Page views per day, last 30 days'),
    data: barData(['events'], 30, 'grouped'),
    state: { kind: 'ready' },
    footer: { engine: 'ae', latencyMs: 418, cache: null, sampled: { days: 2, of: 30 } },
  },
  {
    id: 'open-period',
    title: 'Signups lead onboarding',
    subtitle: 'Daily totals, last 30 days · today is partial',
    spec: spec('line', 'Signed up and onboarding completed per day, last 30 days', {
      dashFromX: openPeriodStart('day', NOW),
    }),
    data: lineData(keys2, 30),
    state: { kind: 'ready' },
    footer: { engine: 'ae', latencyMs: 305, cache: { hit: false, ageS: 0 }, sampled: false },
  },
  {
    id: 'live-disconnected',
    title: 'Events per second',
    subtitle: 'Live, last 15 minutes',
    spec: {
      kind: 'area',
      x: { type: 'time', window: 900_000 },
      y: { type: 'linear' },
      ariaLabel: 'Events per second, last 15 minutes',
    },
    data: areaData(),
    state: { kind: 'live-disconnected', retryInS: 4, buffered: 38, onReconnect: noop },
    footer: { engine: 'do', latencyMs: 9, cache: null, sampled: false },
  },
  {
    id: 'error',
    title: 'Page views by day',
    subtitle: 'Daily totals, last 14 days',
    spec: spec('bar', 'Page views per day, last 14 days'),
    data: barData(['events'], 14, 'grouped', 5),
    state: { kind: 'error', message: 'Analytics Engine timed out after 10 s', onRetry: noop },
    footer: { engine: 'ae', latencyMs: 10_004, cache: null, sampled: false },
  },
  {
    id: 'webgl2',
    title: 'Page views by day',
    subtitle: 'Daily totals, last 14 days',
    spec: spec('bar', 'Page views per day, last 14 days (WebGL2)'),
    data: barData(['events'], 14, 'grouped', 6),
    state: { kind: 'ready' },
    footer: { engine: 'ae', latencyMs: 188, cache: null, sampled: false },
  },
  {
    id: 'no-gpu',
    title: 'Signups by day',
    subtitle: 'Daily totals, last 14 days',
    spec: spec('line', 'Signups per day, last 14 days (table)'),
    data: lineData(['signed_up'], 14, 7),
    state: { kind: 'ready' },
    footer: { engine: 'ae', latencyMs: 201, cache: null, sampled: false },
  },
  {
    id: 'pinned-line',
    title: 'Signups lead onboarding',
    subtitle: 'Daily totals, last 30 days',
    spec: spec('line', 'Signups, onboarding and first events per day, last 30 days'),
    data: lineData(keys3, 30),
    state: { kind: 'ready' },
    pinnedIndex: 10,
  },
  {
    id: 'pinned-stacked',
    title: 'Events by day',
    subtitle: 'Daily totals, last 14 days · stacked',
    spec: spec('stacked_bar', 'Events by day, last 14 days, stacked by event'),
    data: barData(keys3, 14, 'stacked'),
    state: { kind: 'ready' },
    pinnedIndex: 5,
  },
  {
    id: 'pinned-topn',
    title: 'US leads, then Germany',
    subtitle: 'Events by country, last 30 days',
    spec: {
      kind: 'bar',
      x: { type: 'linear' },
      y: { type: 'category' },
      categories: top.categories,
      ariaLabel: 'Events by country, last 30 days',
    },
    data: top.data,
    state: { kind: 'ready' },
    pinnedIndex: 0,
  },
]

const FORCED: Record<string, BackendKind> = { webgl2: 'webgl2', 'no-gpu': 'none' }

declare global {
  interface Window {
    __states: { total: number; final: number }
  }
}
window.__states = { total: cards.length, final: 0 }

function Card({ def, onFinal }: { def: CardDef; onFinal: () => void }) {
  const [seen] = useState({ done: false })
  return (
    <div>
      <ChartCard
        {...def}
        forceBackend={FORCED[def.id]}
        onStatus={(e: ChartStatusEvent) => {
          if (e.status === 'loading' || seen.done) return
          seen.done = true
          onFinal()
        }}
      />
    </div>
  )
}

function App() {
  const onFinal = () => {
    window.__states.final++
    if (window.__states.final === cards.length) {
      // two frames: the renderer draws and the overlay receives its layout
      requestAnimationFrame(() =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            void document.fonts.ready.then(() => {
              document.body.dataset.ready = 'true'
            })
          }),
        ),
      )
    }
  }
  return (
    <>
      {cards.map((c) => (
        <Card key={c.id} def={c} onFinal={onFinal} />
      ))}
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
