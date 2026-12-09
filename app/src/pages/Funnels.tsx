import { useMemo, useState } from 'react'
import { api } from '../api/client'
import type { Breakdown, FunnelQuery } from '../api/types'
import { Card, EChart, Loading, PageHeader, QueryFooter, Segmented, Select, useAsync } from '../components/ui'
import { INK, SERIES, colorFor, fmt } from '../theme'
import { BREAKDOWNS } from './Insights'

const PRESETS: Record<string, string[]> = {
  Activation: ['signed_up', 'onboarding_completed', 'project_created', 'invite_sent'],
  Monetization: ['project_created', 'invite_sent', 'checkout_started', 'plan_upgraded'],
  Acquisition: ['$page', 'signed_up', 'onboarding_completed'],
}

export function Funnels() {
  const names = useAsync(() => api.eventNames(), [])
  const [steps, setSteps] = useState(PRESETS.Activation)
  const [windowDays, setWindowDays] = useState(7)
  const [lastDays, setLastDays] = useState(30)
  const [breakdown, setBreakdown] = useState<Breakdown>('none')

  const q: FunnelQuery = { kind: 'funnel', steps, conversionWindowDays: windowDays, breakdown, range: { lastDays } }
  const res = useAsync(() => api.funnel(q), [JSON.stringify(q)])
  const d = res.data

  const option = useMemo(() => {
    if (!d) return {}
    const top = d.steps[0].count
    const labels = d.steps.map((s, i) => `${i + 1}. ${s.event}`)
    const series = d.byBreakdown
      ? d.byBreakdown.slice(0, 6).map(b => ({
        name: b.label, type: 'bar', barGap: '8%', barMaxWidth: 28,
        itemStyle: { color: colorFor(b.label, breakdown), borderRadius: [4, 4, 0, 0] },
        data: b.counts.map(c => +(c / b.counts[0] * 100).toFixed(1)),
      }))
      : [
        { type: 'bar', barWidth: '46%', barGap: '-100%', silent: true, itemStyle: { color: '#eef4fc', borderRadius: [4, 4, 0, 0] }, data: d.steps.map(() => 100) },
        {
          name: 'Converted', type: 'bar', barWidth: '46%', itemStyle: { color: SERIES[0], borderRadius: [4, 4, 0, 0] },
          label: { show: true, position: 'top', color: INK.primary, fontSize: 12, fontWeight: 600, formatter: (p: { value: number }) => `${p.value}%` },
          data: d.steps.map(s => +(s.count / top * 100).toFixed(1)),
        },
      ]
    return {
      grid: { left: 48, right: 16, top: 28, bottom: 36 },
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(0,0,0,0.03)' } },
        formatter: (ps: { dataIndex: number; seriesName: string; value: number; color: string }[]) => {
          const i = ps[0].dataIndex
          const s = d.steps[i]
          const rows = ps.map(p => `<div class="tip-r"><i style="background:${p.color}"></i><span>${p.seriesName}</span><b>${p.value}%</b></div>`).join('')
          return `<div class="tip-h">${labels[i]}</div>${d.byBreakdown ? rows : `<div class="tip-r"><span>Users</span><b>${fmt.n(s.count)}</b></div><div class="tip-r"><span>Of first step</span><b>${fmt.pct(s.count / top)}</b></div>${i ? `<div class="tip-r"><span>From previous</span><b>${fmt.pct(s.count / d.steps[i - 1].count)}</b></div>` : ''}`}`
        },
        className: 'tooltip echarts-tip', borderWidth: 0, padding: 0, extraCssText: 'box-shadow:none;background:transparent',
      },
      legend: d.byBreakdown ? { top: 0, right: 0, icon: 'roundRect', itemWidth: 10, itemHeight: 10, textStyle: { color: INK.secondary } } : undefined,
      xAxis: { type: 'category', data: labels, axisTick: { show: false }, axisLine: { lineStyle: { color: INK.axis } }, axisLabel: { color: INK.primary, fontSize: 12 } },
      yAxis: { type: 'value', max: 100, axisLabel: { color: INK.secondary, formatter: '{value}%' }, splitLine: { lineStyle: { color: INK.grid } } },
      series,
    }
  }, [d, breakdown])

  const setStep = (i: number, v: string) => setSteps(s => s.map((x, k) => k === i ? v : x))

  return (
    <>
      <PageHeader title="Funnels" sub="Ordered conversion within a window, computed with ClickHouse windowFunnel()" />
      <div className="funnel-layout">
        <Card title="Steps" className="steps-card">
          <div className="row wrap" style={{ marginBottom: 12 }}>
            {Object.keys(PRESETS).map(p => <button key={p} className="chip" onClick={() => setSteps(PRESETS[p])}>{p}</button>)}
          </div>
          <ol className="steps">
            {steps.map((s, i) => (
              <li key={i}>
                <span className="step-n">{i + 1}</span>
                <select value={s} onChange={e => setStep(i, e.target.value)}>
                  {names.data?.map(n => <option key={n}>{n}</option>)}
                </select>
                {steps.length > 2 && <button className="icon" title="Remove step" onClick={() => setSteps(st => st.filter((_, k) => k !== i))}>×</button>}
              </li>
            ))}
          </ol>
          {steps.length < 6 && <button className="link" onClick={() => setSteps(s => [...s, 'plan_upgraded'])}>+ Add step</button>}
          <hr />
          <div className="stack">
            <Select label="Conversion window" value={windowDays} onChange={setWindowDays} options={[1, 3, 7, 14, 30].map(v => ({ value: v, label: `${v} day${v > 1 ? 's' : ''}` }))} />
            <Select label="Breakdown" value={breakdown} onChange={setBreakdown} options={BREAKDOWNS} />
            <Segmented value={lastDays} onChange={setLastDays} options={[{ value: 7, label: '7D' }, { value: 30, label: '30D' }, { value: 90, label: '90D' }]} />
          </div>
        </Card>
        <div className="stack">
          <Card title={d ? <>{fmt.pct(d.steps.at(-1)!.count / d.steps[0].count)} overall conversion</> : 'Conversion'} sub={d ? `${fmt.n(d.steps[0].count)} users entered · ${fmt.n(d.steps.at(-1)!.count)} completed within ${windowDays} days` : ' '}>
            {!d || res.loading ? <Loading h={320} /> : <EChart option={option} height={320} />}
            <QueryFooter meta={d?.meta} />
          </Card>
          {d && (
            <Card title="Step detail">
              <table className="tbl">
                <thead><tr><th>Step</th><th className="num">Users</th><th className="num">Step conversion</th><th className="num">Drop-off</th><th className="num">Median time from previous</th></tr></thead>
                <tbody>
                  {d.steps.map((s, i) => {
                    const prev = i ? d.steps[i - 1].count : s.count
                    return (
                      <tr key={i}>
                        <td>{i + 1}. <span className="mono">{s.event}</span></td>
                        <td className="num mono">{fmt.n(s.count)}</td>
                        <td className="num mono">{i ? fmt.pct(s.count / prev) : '—'}</td>
                        <td className="num mono">{i ? fmt.n(prev - s.count) : '—'}</td>
                        <td className="num mono">{s.medianSecondsFromPrev ? fmt.dur(s.medianSecondsFromPrev) : '—'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </Card>
          )}
        </div>
      </div>
    </>
  )
}
