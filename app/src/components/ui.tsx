import { useEffect, useRef, useState, type ReactNode } from 'react'
import * as echarts from 'echarts'
import type { QueryMeta } from '../api/types'
import { fmt } from '../theme'

export function Card({ title, sub, right, children, className = '' }: { title?: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || right) && (
        <header className="card-h">
          <div><h3>{title}</h3>{sub && <p className="muted">{sub}</p>}</div>
          {right}
        </header>
      )}
      {children}
    </section>
  )
}

export function PageHeader({ title, sub, right }: { title: string; sub?: ReactNode; right?: ReactNode }) {
  return (
    <div className="page-h">
      <div><h1>{title}</h1>{sub && <p className="muted">{sub}</p>}</div>
      {right && <div className="row">{right}</div>}
    </div>
  )
}

export function Stat({ label, value, delta, foot, live }: { label: string; value: string; delta?: number; foot?: ReactNode; live?: boolean }) {
  return (
    <div className="stat">
      <div className="stat-l">{live && <span className="pulse" />}{label}</div>
      <div className="stat-v">{value}</div>
      <div className="stat-f">
        {delta != null && <span className={delta >= 0 ? 'up' : 'down'}>{delta >= 0 ? '▲' : '▼'} {fmt.pct(Math.abs(delta))}</span>}
        {foot && <span className="muted">{foot}</span>}
      </div>
    </div>
  )
}

export function Segmented<T extends string | number>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="seg">
      {options.map(o => (
        <button key={String(o.value)} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  )
}

export function Select<T extends string | number>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label?: string }) {
  return (
    <label className="select">
      {label && <span>{label}</span>}
      <select value={String(value)} onChange={e => {
        const o = options.find(o => String(o.value) === e.target.value)
        if (o) onChange(o.value)
      }}>
        {options.map(o => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}
      </select>
    </label>
  )
}

/** Footer on every query card: which storage tier served it, and the SQL it compiled to. */
export function QueryFooter({ meta }: { meta?: QueryMeta }) {
  const [open, setOpen] = useState(false)
  if (!meta) return null
  const tier = { rollup: 'ClickHouse rollup (materialized view)', clickhouse: 'ClickHouse raw events', archive: 'Iceberg archive via DuckDB' }[meta.source]
  return (
    <div className="qfoot">
      <div className="row">
        <span className={`tier tier-${meta.source}`}>{tier}</span>
        <span className="muted">{meta.durationMs} ms · {fmt.compact(meta.rowsRead)} rows read{meta.cached ? ' · cached' : ''}</span>
        <button className="link" onClick={() => setOpen(o => !o)}>{open ? 'Hide SQL' : 'View SQL'}</button>
      </div>
      {open && <pre className="sql">{meta.sql}</pre>}
    </div>
  )
}

export function EChart({ option, height = 300 }: { option: echarts.EChartsCoreOption; height?: number }) {
  const ref = useRef<HTMLDivElement>(null)
  const chart = useRef<echarts.ECharts | null>(null)
  useEffect(() => {
    const c = echarts.init(ref.current!, undefined, { renderer: 'svg' })
    chart.current = c
    const ro = new ResizeObserver(() => c.resize())
    ro.observe(ref.current!)
    return () => { ro.disconnect(); c.dispose() }
  }, [])
  useEffect(() => { chart.current?.setOption(option, true) }, [option])
  return <div ref={ref} style={{ height }} />
}

export function Loading({ h = 260 }: { h?: number }) {
  return <div className="loading" style={{ height: h }}><span /></div>
}

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T>()
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let live = true
    setLoading(true)
    fn().then(d => { if (live) { setData(d); setLoading(false) } })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return { data, loading }
}

export function useInterval(cb: () => void, ms: number) {
  const saved = useRef(cb)
  saved.current = cb
  useEffect(() => { const id = setInterval(() => saved.current(), ms); return () => clearInterval(id) }, [ms])
}
