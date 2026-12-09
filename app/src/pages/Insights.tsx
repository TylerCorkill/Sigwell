import { useMemo, useState } from 'react'
import { api } from '../api/client'
import type { Aggregation, Breakdown, InsightsQuery, Interval } from '../api/types'
import { Legend, TimeSeries } from '../components/TimeSeries'
import { Card, Loading, PageHeader, QueryFooter, Segmented, Select, useAsync } from '../components/ui'
import { colorFor, fmt } from '../theme'

export const BREAKDOWNS: { value: Breakdown; label: string }[] = [
  { value: 'none', label: 'No breakdown' }, { value: 'country', label: 'Country' }, { value: 'os', label: 'OS' },
  { value: 'browser', label: 'Browser' }, { value: 'referrer_domain', label: 'Referrer' },
]
export const RANGES = [
  { value: 0, label: 'Today' }, { value: 7, label: '7D' }, { value: 30, label: '30D' }, { value: 90, label: '90D' }, { value: 365, label: '12M' },
]
const INTERVALS: Record<number, Interval[]> = { 0: ['minute', 'hour'], 7: ['hour', 'day'], 30: ['day', 'week'], 90: ['day', 'week'], 365: ['week'] }

export function Insights() {
  const names = useAsync(() => api.eventNames(), [])
  const [events, setEvents] = useState(['signed_up', 'project_created'])
  const [aggregation, setAggregation] = useState<Aggregation>('total')
  const [breakdown, setBreakdown] = useState<Breakdown>('none')
  const [lastDays, setLastDays] = useState(30)
  const [interval, setInterval] = useState<Interval>('day')
  const [view, setView] = useState<'chart' | 'table'>('chart')

  const allowed = INTERVALS[lastDays]
  const iv = allowed.includes(interval) ? interval : allowed[allowed.length > 1 && lastDays === 0 ? 1 : 0]
  // A breakdown over several events explodes the series count; keep one event when breaking down.
  const qEvents = breakdown === 'none' ? events : events.slice(0, 1)
  const q: InsightsQuery = { kind: 'insights', events: qEvents, aggregation, breakdown, interval: iv, range: { lastDays } }
  const res = useAsync(() => api.insights(q), [JSON.stringify(q)])

  const color = (label: string) => breakdown === 'none' ? colorFor(label) : colorFor(label, breakdown)
  const totals = useMemo(() => res.data?.series.map(s => ({ label: s.label, total: s.data.reduce((a, b) => a + b, 0) })).sort((a, b) => b.total - a.total) ?? [], [res.data])

  const toggle = (n: string) => setEvents(ev => ev.includes(n) ? (ev.length > 1 ? ev.filter(e => e !== n) : ev) : [...ev, n])

  return (
    <>
      <PageHeader title="Insights" sub="Event trends over time. Each change compiles a typed query spec to ClickHouse SQL." />
      <Card className="builder">
        <div className="builder-row">
          <span className="builder-l">Events</span>
          <div className="chips">
            {names.data?.map(n => (
              <button key={n} className={`chip ${events.includes(n) ? 'on' : ''}`} onClick={() => toggle(n)}>
                {events.includes(n) && <i style={{ background: colorFor(n) }} />}{n}
              </button>
            ))}
          </div>
        </div>
        <div className="builder-row">
          <span className="builder-l">Measure</span>
          <Segmented value={aggregation} onChange={setAggregation} options={[{ value: 'total', label: 'Total events' }, { value: 'unique_users', label: 'Unique users' }]} />
          <Select label="Breakdown" value={breakdown} onChange={setBreakdown} options={BREAKDOWNS} />
          {breakdown !== 'none' && events.length > 1 && <span className="hint">Breaking down <b>{events[0]}</b> only</span>}
          <span className="spacer" />
          <Segmented value={lastDays} onChange={setLastDays} options={RANGES} />
          <Segmented value={iv} onChange={setInterval} options={allowed.map(a => ({ value: a, label: a[0].toUpperCase() + a.slice(1) }))} />
        </div>
      </Card>

      <Card
        title={qEvents.join(', ')}
        sub={`${aggregation === 'total' ? 'Total events' : 'Unique users'} per ${iv}${breakdown !== 'none' ? ` by ${breakdown}` : ''}`}
        right={<div className="row"><Legend items={totals.map(t => t.label)} color={color} /><Segmented value={view} onChange={setView} options={[{ value: 'chart', label: 'Chart' }, { value: 'table', label: 'Table' }]} /></div>}
      >
        {!res.data || res.loading ? <Loading h={340} /> : view === 'chart'
          ? <TimeSeries timestamps={res.data.timestamps} series={res.data.series} height={340} color={color} timeFmt={iv === 'day' || iv === 'week' ? 'day' : 'hour'} />
          : (
            <div className="table-wrap">
              <table className="tbl">
                <thead><tr><th>Series</th><th className="num">Total</th><th className="num">Share</th><th className="num">Avg / {iv}</th></tr></thead>
                <tbody>
                  {totals.map(t => {
                    const all = totals.reduce((a, b) => a + b.total, 0)
                    return (
                      <tr key={t.label}>
                        <td><span className="evt"><i style={{ background: color(t.label) }} />{t.label}</span></td>
                        <td className="num mono">{fmt.n(t.total)}</td>
                        <td className="num mono">{fmt.pct(t.total / all)}</td>
                        <td className="num mono">{fmt.n(t.total / res.data!.timestamps.length)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        <QueryFooter meta={res.data?.meta} />
      </Card>
    </>
  )
}
