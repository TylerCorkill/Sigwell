import { Fragment, useState } from 'react'
import { api } from '../api/client'
import { Card, PageHeader, useAsync } from '../components/ui'
import { colorFor, fmt } from '../theme'

export function Setup() {
  const project = useAsync(() => api.project(), [])
  const defs = useAsync(() => api.eventDefinitions(), [])
  const [open, setOpen] = useState<string | null>(null)
  const [reveal, setReveal] = useState(false)
  const p = project.data
  const key = p ? (reveal ? p.writeKey : p.writeKey.slice(0, 8) + '•'.repeat(12)) : ''

  const snippet = `import { Analytics } from '@acme/analytics-web'

const analytics = Analytics.load({
  writeKey: '${p?.writeKey.slice(0, 8) ?? ''}…',
  host: 'https://${p?.region ?? 'us'}.ingest.example.com', // POST /v1/batch
  flushAt: 20,          // events
  flushInterval: 10000, // ms; also flushes on page hide
})

analytics.identify('user_1234', { plan: 'pro' })
analytics.track('project_created', { template: 'web' })
analytics.page()`

  return (
    <>
      <PageHeader title="Data & setup" sub="Project keys, SDK install, and the tracking plan the enricher validates against" />
      <div className="grid-2">
        <Card title="Project">
          {p && (
            <dl className="kv">
              <div><dt>Name</dt><dd>{p.name}</dd></div>
              <div><dt>Project ID</dt><dd className="mono">{p.id}</dd></div>
              <div><dt>Region</dt><dd>{p.region.toUpperCase()} · pinned at creation</dd></div>
              <div><dt>Ingest host</dt><dd className="mono">{p.region}.ingest.example.com</dd></div>
              <div><dt>Write key</dt><dd className="mono">{key} <button className="link" onClick={() => setReveal(r => !r)}>{reveal ? 'Hide' : 'Reveal'}</button></dd></div>
              <div><dt>Retention</dt><dd>13 months queryable · archive kept indefinitely</dd></div>
            </dl>
          )}
        </Card>
        <Card title="Install the web SDK" sub="Segment-Spec compatible: existing Segment and RudderStack SDKs work too">
          <pre className="sql">{snippet}</pre>
        </Card>
      </div>
      <Card title="Tracking plan" sub="Events not in the plan, or missing required properties, go to the dead-letter topic">
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Event</th><th>Description</th><th>Status</th><th className="num">Volume (7 d)</th><th className="num">Last seen</th></tr></thead>
            <tbody>
              {defs.data?.map(d => (
                <Fragment key={d.name}>
                  <tr className="clickable" onClick={() => setOpen(o => o === d.name ? null : d.name)}>
                    <td><span className="evt"><i style={{ background: colorFor(d.name) }} />{d.name}</span></td>
                    <td className="muted">{d.description}</td>
                    <td>{d.inPlan ? <span className="badge badge-good"><i>✓</i>In plan</span> : <span className="badge badge-warning"><i>!</i>Unplanned</span>}</td>
                    <td className="num mono">{fmt.n(d.volume7d)}</td>
                    <td className="num muted">{fmt.ago(d.lastSeen)}</td>
                  </tr>
                  {open === d.name && (
                    <tr className="sub"><td colSpan={5}>
                      <table className="tbl inner">
                        <thead><tr><th>Property</th><th>Type</th><th>Required</th></tr></thead>
                        <tbody>{d.properties.map(pr => <tr key={pr.name}><td className="mono">{pr.name}</td><td>{pr.type}</td><td>{pr.required ? 'Yes' : 'No'}</td></tr>)}</tbody>
                      </table>
                      {!d.inPlan && <button className="btn primary" style={{ marginTop: 10 }} disabled title="Prototype">Add to tracking plan</button>}
                    </td></tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  )
}
