import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api/client'
import type { EventRow, LiveTick } from '../api/types'
import { Legend, TimeSeries } from '../components/TimeSeries'
import { Card, PageHeader, Select } from '../components/ui'
import { colorFor, fmt } from '../theme'

const MAX_ROWS = 200

export function Live() {
  const [events, setEvents] = useState<EventRow[]>([])
  const [paused, setPaused] = useState(false)
  const [filter, setFilter] = useState('all')
  const [selected, setSelected] = useState<EventRow | null>(null)
  const [ticks, setTicks] = useState<LiveTick[]>(() => api.recentTicks().slice(-600))
  const pausedRef = useRef(paused)
  pausedRef.current = paused

  useEffect(() => api.subscribeEvents(batch => {
    if (pausedRef.current) return
    setEvents(prev => [...batch.reverse(), ...prev].slice(0, MAX_ROWS))
  }), [])
  useEffect(() => api.subscribeTicks(t => setTicks(prev => [...prev.slice(-599), t])), [])

  const names = useMemo(() => [...new Set(Object.keys(ticks[0]?.counts ?? {}))], [ticks])
  const shown = filter === 'all' ? events : events.filter(e => e.event === filter)

  const chartNames = ['signed_up', 'project_created', 'invite_sent', 'dashboard_viewed']
  // 10 s windows: at this volume most 1 s windows for rarer events are zero.
  const chart = useMemo(() => {
    const keys: number[] = []
    const rows = new Map<number, Record<string, number>>()
    for (const t of ticks) {
      const b = Math.floor(t.t / 10) * 10
      if (!rows.has(b)) { rows.set(b, {}); keys.push(b) }
      const r = rows.get(b)!
      for (const n of chartNames) r[n] = (r[n] ?? 0) + (t.counts[n] ?? 0)
    }
    const full = keys.slice(1, -1)
    return { timestamps: full, series: chartNames.map(n => ({ label: n, data: full.map(k => rows.get(k)![n]) })) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticks])

  return (
    <>
      <PageHeader
        title="Live events"
        sub="Enriched events seconds after ingest: collector → Kafka → enricher → live gateway"
        right={<>
          <Select value={filter} onChange={setFilter} options={[{ value: 'all', label: 'All events' }, ...names.map(n => ({ value: n, label: n }))]} />
          <button className={paused ? 'btn primary' : 'btn'} onClick={() => setPaused(p => !p)}>{paused ? '▶ Resume' : '❚❚ Pause'}</button>
        </>}
      />
      <Card title="Events per 10 seconds" sub="Last 10 minutes · $page hidden (it would dwarf the rest)" right={<Legend items={chartNames} />}>
        <TimeSeries timestamps={chart.timestamps} series={chart.series} height={160} timeFmt="second" />
      </Card>
      <div className={`live-layout ${selected ? 'with-detail' : ''}`}>
        <Card title={<>{!paused && <span className="pulse" />}Event stream</>} sub={paused ? 'Paused, new events are being dropped from view' : 'Sampled: at most 3 page views per second are shown'}>
          <div className="table-wrap tall">
            <table className="tbl">
              <thead><tr><th>Time</th><th>Event</th><th>Person</th><th>Path</th><th>Country</th><th>Device</th><th className="num">Ingest lag</th></tr></thead>
              <tbody>
                {shown.map(e => (
                  <tr key={e.messageId} className={selected?.messageId === e.messageId ? 'sel' : ''} onClick={() => setSelected(e)}>
                    <td className="mono muted">{fmt.time(e.timestamp)}</td>
                    <td><span className="evt"><i style={{ background: colorFor(e.event) }} />{e.event}</span></td>
                    <td className="mono">{e.userId ?? <span className="muted">{e.anonymousId}</span>}</td>
                    <td className="mono muted">{e.path}</td>
                    <td>{e.country}</td>
                    <td className="muted">{e.os} · {e.browser}</td>
                    <td className="num mono muted">{e.receivedAt - e.timestamp} ms</td>
                  </tr>
                ))}
                {!shown.length && <tr><td colSpan={7} className="empty">Waiting for events…</td></tr>}
              </tbody>
            </table>
          </div>
        </Card>
        {selected && (
          <Card title={selected.event} sub={`${selected.type} call · stored row (docs/07 §3)`} right={<button className="link" onClick={() => setSelected(null)}>Close</button>}>
            <pre className="json">{JSON.stringify(selected.raw, null, 2)}</pre>
          </Card>
        )}
      </div>
    </>
  )
}
