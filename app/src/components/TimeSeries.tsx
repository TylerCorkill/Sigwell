import { useEffect, useRef } from 'react'
import uPlot from 'uplot'
import 'uplot/dist/uPlot.min.css'
import type { Series } from '../api/types'
import { INK, colorFor, fmt } from '../theme'

interface Props {
  timestamps: number[]
  series: Series[]
  height?: number
  /** Area fill under a single series. */
  fill?: boolean
  /** Time format for the tooltip header. */
  timeFmt?: 'second' | 'hour' | 'day'
  /** Colour per series label. Defaults to the stable per-event colour. */
  color?: (label: string) => string
}

/** uPlot line chart (doc 02 §3.9: canvas, handles millions of points) with a crosshair tooltip. */
export function TimeSeries({ timestamps, series, height = 260, fill, timeFmt = 'day', color = l => colorFor(l) }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const plot = useRef<uPlot | null>(null)
  const tip = useRef<HTMLDivElement>(null)
  const shape = series.map(s => s.label).join('|') + fill

  // Rebuild only when the series set changes; plain data updates go through setData,
  // which is how live tiles append points without a full re-render.
  useEffect(() => {
    const el = host.current!
    const fmtT = (ts: number) => {
      const d = new Date(ts * 1000)
      if (timeFmt === 'second') return d.toLocaleTimeString('en-US', { hour12: false })
      if (timeFmt === 'hour') return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
      return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
    }
    const opts: uPlot.Options = {
      width: el.clientWidth, height,
      legend: { show: false },
      cursor: { points: { size: 8, width: 2 }, drag: { x: false, y: false } },
      scales: { x: { time: true }, y: { range: (_u, _min, max) => [0, max * 1.1 || 1] } },
      axes: [
        { stroke: INK.secondary, grid: { show: false }, ticks: { stroke: INK.axis, size: 4 }, font: '11px system-ui' },
        { stroke: INK.secondary, grid: { stroke: INK.grid, width: 1 }, ticks: { show: false }, font: '11px system-ui', size: 52, values: (_u, v) => v.map(fmt.compact) },
      ],
      series: [
        {},
        ...series.map(s => {
          const c = color(s.label)
          return { label: s.label, stroke: c, width: 2, points: { show: false }, fill: fill ? c + '1f' : undefined }
        }),
      ],
      hooks: {
        setCursor: [u => {
          const t = tip.current!
          const i = u.cursor.idx
          if (i == null || u.cursor.left! < 0) { t.style.display = 'none'; return }
          const rows = series
            .map((s, k) => ({ label: s.label, v: u.data[k + 1][i] as number, c: color(s.label) }))
            .sort((a, b) => b.v - a.v)
            .slice(0, 8)
          t.innerHTML = `<div class="tip-h">${fmtT(u.data[0][i] as number)}</div>` + rows.map(r =>
            `<div class="tip-r"><i style="background:${r.c}"></i><span>${r.label}</span><b>${fmt.n(r.v ?? 0)}</b></div>`).join('')
          t.style.display = 'block'
          const x = u.cursor.left! + 64
          t.style.left = (x + 200 > el.clientWidth ? x - 230 : x + 12) + 'px'
          t.style.top = Math.max(0, u.cursor.top! - 20) + 'px'
        }],
      },
    }
    const u = new uPlot(opts, [timestamps, ...series.map(s => s.data)], el)
    plot.current = u
    const ro = new ResizeObserver(() => u.setSize({ width: el.clientWidth, height }))
    ro.observe(el)
    return () => { ro.disconnect(); u.destroy(); plot.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape, height])

  useEffect(() => {
    plot.current?.setData([timestamps, ...series.map(s => s.data)])
  }, [timestamps, series])

  return (
    <div className="ts-wrap" onMouseLeave={() => tip.current && (tip.current.style.display = 'none')}>
      <div ref={host} />
      <div ref={tip} className="tooltip" />
    </div>
  )
}

export function Legend({ items, color = l => colorFor(l) }: { items: string[]; color?: (l: string) => string }) {
  if (items.length < 2) return null
  return (
    <div className="legend">
      {items.map(l => <span key={l}><i style={{ background: color(l) }} />{l}</span>)}
    </div>
  )
}
