import { useEffect, useMemo, useState } from 'react'
import { api } from '../api/client'
import type { LiveTick } from '../api/types'
import { Legend, TimeSeries } from '../components/TimeSeries'
import { Card, Loading, PageHeader, QueryFooter, Stat, useAsync } from '../components/ui'
import { SERIES, fmt } from '../theme'

const sum = (a: number[]) => a.reduce((x, y) => x + y, 0)

function useLiveTicks() {
  const [ticks, setTicks] = useState<LiveTick[]>(() => api.recentTicks())
  useEffect(() => api.subscribeTicks(t => setTicks(prev => [...prev.slice(-899), t])), [])
  return ticks
}

export function Overview() {
  const ticks = useLiveTicks()
  const today = useAsync(() => api.insights({ kind: 'insights', events: ['$page', 'signed_up', 'plan_upgraded'], aggregation: 'total', breakdown: 'none', interval: 'hour', range: { lastDays: 0 } }), [])
  const dau = useAsync(() => api.insights({ kind: 'insights', events: ['$page'], aggregation: 'unique_users', breakdown: 'none', interval: 'day', range: { lastDays: 30 } }), [])
  const trend = useAsync(() => api.insights({ kind: 'insights', events: ['project_created', 'signed_up', 'invite_sent', 'onboarding_completed'], aggregation: 'total', breakdown: 'none', interval: 'day', range: { lastDays: 30 } }), [])

  // Live: events/s in 10 s windows over the 15-minute Redis window (doc 02 §3.5).
  const live = useMemo(() => {
    const buckets = new Map<number, number>()
    for (const t of ticks) {
      const b = Math.floor(t.t / 10) * 10
      buckets.set(b, (buckets.get(b) ?? 0) + sum(Object.values(t.counts)))
    }
    const keys = [...buckets.keys()].sort((a, b) => a - b).slice(1, -1) // drop partial edge windows
    return {
      timestamps: keys,
      series: [{ label: 'events / s', data: keys.map(k => +(buckets.get(k)! / 10).toFixed(1)) }],
      lastMin: sum(ticks.slice(-60).map(t => sum(Object.values(t.counts)))),
      signups15: sum(ticks.map(t => t.counts.signed_up ?? 0)),
    }
  }, [ticks])

  const todayTotals = today.data?.series.map(s => sum(s.data)) ?? []
  // Compare complete days only: yesterday vs the same weekday a week earlier.
  const dauSeries = dau.data?.series[0].data ?? []
  const dauYesterday = dauSeries.at(-2) ?? 0
  const dauWeekBefore = dauSeries.at(-9) ?? 1

  return (
    <>
      <PageHeader title="Overview" sub="Acme Web App · all times UTC" />
      <div className="stats">
        <Stat live label="Events / min" value={fmt.n(live.lastMin)} foot="live gateway · 1 s windows" />
        <Stat label="Page views today" value={todayTotals[0] != null ? fmt.compact(todayTotals[0]) : '—'} foot="since 00:00" />
        <Stat label="Active users yesterday" value={dauYesterday ? fmt.compact(dauYesterday) : '—'} delta={dauYesterday ? dauYesterday / dauWeekBefore - 1 : undefined} foot="vs a week earlier" />
        <Stat label="Sign-ups today" value={todayTotals[1] != null ? fmt.n(todayTotals[1]) : '—'} foot={`${live.signups15} in the last 15 min`} />
        <Stat label="Upgrades today" value={todayTotals[2] != null ? fmt.n(todayTotals[2]) : '—'} foot="plan_upgraded" />
      </div>

      <div className="grid-2">
        <Card title={<><span className="pulse" />Live events per second</>} sub="Last 15 minutes in 10 s windows · pushed over WebSocket, appended without re-rendering">
          <TimeSeries timestamps={live.timestamps} series={live.series} height={220} fill timeFmt="second" color={() => SERIES[0]} />
        </Card>
        <Card title="Daily active users" sub="Unique distinct_id with any page view · last 30 days (today is partial)">
          {dau.data ? <TimeSeries timestamps={dau.data.timestamps} series={dau.data.series.map(s => ({ ...s, label: 'Daily active users' }))} height={220} fill color={() => SERIES[0]} /> : <Loading h={220} />}
          <QueryFooter meta={dau.data?.meta} />
        </Card>
      </div>

      <Card title="Activation events" sub="Daily totals · last 30 days (page and dashboard views are on Insights; they'd flatten these)" right={<Legend items={trend.data?.series.map(s => s.label) ?? []} />}>
        {trend.data ? <TimeSeries timestamps={trend.data.timestamps} series={trend.data.series} height={280} /> : <Loading h={280} />}
        <QueryFooter meta={trend.data?.meta} />
      </Card>
    </>
  )
}
