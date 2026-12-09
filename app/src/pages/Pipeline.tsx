import { useEffect, useState, type ReactNode } from 'react'
import { api } from '../api/client'
import type { PipelineStatus } from '../api/types'
import { Card, PageHeader, useInterval } from '../components/ui'
import { STATUS, fmt } from '../theme'

type Level = 'good' | 'warning' | 'critical'
const ICON: Record<Level, string> = { good: '✓', warning: '!', critical: '×' }

function Badge({ level, children }: { level: Level; children: ReactNode }) {
  return <span className={`badge badge-${level}`}><i style={{ background: STATUS[level] }}>{ICON[level]}</i>{children}</span>
}

function Node({ title, tech, level, metrics }: { title: string; tech: string; level: Level; metrics: [string, string][] }) {
  return (
    <div className={`node node-${level}`}>
      <div className="node-h"><b>{title}</b><Badge level={level}>{level === 'good' ? 'Healthy' : level === 'warning' ? 'Degraded' : 'Down'}</Badge></div>
      <div className="muted small">{tech}</div>
      <dl>{metrics.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
    </div>
  )
}

export function Pipeline() {
  const [p, setP] = useState<PipelineStatus>()
  const load = () => api.pipeline().then(setP)
  useEffect(() => { load() }, [])
  useInterval(load, 2000)
  if (!p) return null

  const lvl = (v: number, warn: number, crit: number): Level => v >= crit ? 'critical' : v >= warn ? 'warning' : 'good'
  const enricherLag = p.kafkaLag[0].lag
  const dlqTotal = p.dlqLastHour.reduce((a, b) => a + b.count, 0)
  const sinceFlush = (Date.now() - p.archiveLastFlush) / 1000

  return (
    <>
      <PageHeader title="Pipeline health" sub="Every hop from doc 02 §2, refreshed every 2 s. Targets: live < 2 s p95, ClickHouse ingest lag < 5 s." />
      <div className="flow">
        <Node title="Collector" tech="Rust · axum + rdkafka · stateless" level={lvl(p.collectorP99Ms, 50, 200)}
          metrics={[['Requests / s', fmt.n(p.collectorRps)], ['p99 to Kafka ack', `${p.collectorP99Ms} ms`], ['429s (rate limit)', '0']]} />
        <div className="arrow">→</div>
        <Node title="raw_events" tech="Redpanda · 48 partitions · 7 d retention" level={lvl(enricherLag, 5000, 50000)}
          metrics={[['Consumer lag (enricher)', fmt.n(enricherLag)], ['Lag (archive sink)', fmt.n(p.kafkaLag[1].lag)]]} />
        <div className="arrow">→</div>
        <Node title="Enricher" tech="validate · geo/UA · identity · dedupe" level={lvl(dlqTotal, 500, 5000)}
          metrics={[['Dead-lettered (1 h)', fmt.n(dlqTotal)], ['Dedupe window', '24 h (Redis SETNX)']]} />
        <div className="arrow">→</div>
        <div className="flow-fan">
          <Node title="ClickHouse" tech="ReplacingMergeTree · hot SSD + warm S3" level={lvl(p.clickhouseIngestLagSec, 5, 30)}
            metrics={[['Ingest lag', `${p.clickhouseIngestLagSec} s`], ['Kafka lag', fmt.n(p.kafkaLag[2].lag)]]} />
          <Node title="Live aggregator → Redis" tech="1 s / 10 s windows · WebSocket fan-out" level={lvl(p.liveLatencyP95Ms, 2000, 5000)}
            metrics={[['Event → chart p95', `${(p.liveLatencyP95Ms / 1000).toFixed(2)} s`], ['Kafka lag', fmt.n(p.kafkaLag[3].lag)]]} />
          <Node title="Archive" tech="Parquet + Iceberg on S3 · every 5 min / 128 MB" level={lvl(sinceFlush, 420, 900)}
            metrics={[['Last flush', fmt.ago(p.archiveLastFlush)], ['Files today', fmt.n(p.archiveFilesToday)]]} />
        </div>
      </div>

      <div className="grid-2">
        <Card title="Dead-letter queue" sub="Last hour, by reason. Fix the tracking plan or the SDK, then replay.">
          <table className="tbl">
            <thead><tr><th>Reason</th><th className="num">Events</th></tr></thead>
            <tbody>{p.dlqLastHour.map(d => <tr key={d.reason}><td className="mono small">{d.reason}</td><td className="num mono">{fmt.n(d.count)}</td></tr>)}</tbody>
          </table>
          <div className="row" style={{ marginTop: 12 }}>
            <button className="btn" disabled title="Prototype">Inspect samples</button>
            <button className="btn" disabled title="Prototype">Replay from raw_events…</button>
          </div>
        </Card>
        <Card title="Storage tiers" sub="Where data lives as it ages">
          <table className="tbl">
            <thead><tr><th>Tier</th><th>Holds</th><th className="num">Size</th></tr></thead>
            <tbody>{p.storage.map(s => <tr key={s.tier}><td><b>{s.tier}</b></td><td className="muted">{s.detail}</td><td className="num mono">{fmt.bytes(s.bytes)}</td></tr>)}</tbody>
          </table>
          <p className="muted small" style={{ marginTop: 12 }}>Queries pick a tier automatically: rollups first, raw ClickHouse ≤ 13 months, the Iceberg archive via DuckDB beyond that.</p>
        </Card>
      </div>
    </>
  )
}
