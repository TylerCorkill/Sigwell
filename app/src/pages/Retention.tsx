import { useMemo, useState } from 'react'
import { api } from '../api/client'
import type { RetentionQuery } from '../api/types'
import { Card, EChart, Loading, PageHeader, QueryFooter, Segmented, Select, useAsync } from '../components/ui'
import { INK, SEQ_BLUE, SERIES, fmt } from '../theme'

/** Sequential blue: light = low retention, dark = high. */
function cellColor(v: number) {
  const i = Math.min(SEQ_BLUE.length - 1, Math.floor(Math.pow(v, 0.7) * SEQ_BLUE.length))
  return { background: SEQ_BLUE[i], color: i >= 6 ? '#fff' : '#191919' }
}

export function Retention() {
  const names = useAsync(() => api.eventNames(), [])
  const [startEvent, setStart] = useState('signed_up')
  const [returnEvent, setReturn] = useState('dashboard_viewed')
  const [period, setPeriod] = useState<'day' | 'week'>('week')
  const q: RetentionQuery = { kind: 'retention', startEvent, returnEvent, period, cohorts: period === 'week' ? 10 : 14 }
  const res = useAsync(() => api.retention(q), [JSON.stringify(q)])
  const d = res.data
  const evOpts = (names.data ?? []).map(n => ({ value: n, label: n }))

  // Weighted average across cohorts, per period.
  const curve = useMemo(() => {
    if (!d) return null
    const n = d.cohorts[0].values.length
    const avg = Array.from({ length: n }, (_, p) => {
      const cs = d.cohorts.filter(c => c.values.length > p)
      const users = cs.reduce((a, c) => a + c.size, 0)
      return cs.reduce((a, c) => a + c.values[p] * c.size, 0) / users
    })
    return avg
  }, [d])

  const label = (ms: number) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const unit = period === 'day' ? 'Day' : 'Week'

  return (
    <>
      <PageHeader title="Retention" sub="Of the people who did the first event, how many came back and did the second?" />
      <Card className="builder">
        <div className="builder-row">
          <Select label="First did" value={startEvent} onChange={setStart} options={evOpts} />
          <Select label="Came back and did" value={returnEvent} onChange={setReturn} options={evOpts} />
          <span className="spacer" />
          <Segmented value={period} onChange={setPeriod} options={[{ value: 'day', label: 'Daily' }, { value: 'week', label: 'Weekly' }]} />
        </div>
      </Card>

      {curve && (
        <Card title="Retention curve" sub={`Weighted average across cohorts · ${unit.toLowerCase()} 1 ${fmt.pct(curve[1] ?? 0)} · ${unit.toLowerCase()} ${curve.length - 1} ${fmt.pct(curve.at(-1)!)}`}>
          <EChart height={220} option={{
            grid: { left: 44, right: 16, top: 16, bottom: 28 },
            tooltip: { trigger: 'axis', valueFormatter: (v: number) => `${v}%` },
            xAxis: { type: 'category', boundaryGap: false, data: curve.map((_, i) => `${unit} ${i}`), axisTick: { show: false }, axisLine: { lineStyle: { color: INK.axis } }, axisLabel: { color: INK.secondary } },
            yAxis: { type: 'value', max: 100, axisLabel: { color: INK.secondary, formatter: '{value}%' }, splitLine: { lineStyle: { color: INK.grid } } },
            series: [{ name: 'Retained', type: 'line', smooth: false, symbolSize: 8, lineStyle: { width: 2, color: SERIES[0] }, itemStyle: { color: SERIES[0], borderColor: '#fff', borderWidth: 2 }, areaStyle: { color: SERIES[0] + '1f' }, data: curve.map(v => +(v * 100).toFixed(1)) }],
          }} />
        </Card>
      )}

      <Card title="Cohorts" sub={`Grouped by the ${period} of ${startEvent}. Each cell is the share who did ${returnEvent} in that ${period}.`}>
        {!d || res.loading ? <Loading h={360} /> : (
          <div className="table-wrap">
            <table className="tbl cohort">
              <thead>
                <tr><th>Cohort</th><th className="num">Users</th>{d.cohorts.at(-1) && d.cohorts[0].values.map((_, i) => <th key={i} className="num">{unit} {i}</th>)}</tr>
              </thead>
              <tbody>
                {d.cohorts.map(c => (
                  <tr key={c.start}>
                    <td className="mono">{label(c.start)}</td>
                    <td className="num mono">{fmt.n(c.size)}</td>
                    {d.cohorts[0].values.map((_, i) => i < c.values.length
                      ? <td key={i} className="num mono cell" style={cellColor(c.values[i])} title={`${fmt.n(c.values[i] * c.size)} users`}>{fmt.pct(c.values[i], 0)}</td>
                      : <td key={i} className="cell empty-cell" />)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <QueryFooter meta={d?.meta} />
      </Card>
    </>
  )
}
