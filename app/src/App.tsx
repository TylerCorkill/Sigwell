import { useEffect, useState } from 'react'
import { Funnels } from './pages/Funnels'
import { Insights } from './pages/Insights'
import { Live } from './pages/Live'
import { Overview } from './pages/Overview'
import { Pipeline } from './pages/Pipeline'
import { Retention } from './pages/Retention'
import { Setup } from './pages/Setup'

const ROUTES = [
  { id: 'overview', label: 'Overview', icon: '◧', el: Overview, group: 'Analyze' },
  { id: 'live', label: 'Live events', icon: '◉', el: Live, group: 'Analyze' },
  { id: 'insights', label: 'Insights', icon: '⟋', el: Insights, group: 'Analyze' },
  { id: 'funnels', label: 'Funnels', icon: '▽', el: Funnels, group: 'Analyze' },
  { id: 'retention', label: 'Retention', icon: '▦', el: Retention, group: 'Analyze' },
  { id: 'pipeline', label: 'Pipeline health', icon: '⇉', el: Pipeline, group: 'Operate' },
  { id: 'setup', label: 'Data & setup', icon: '⚙', el: Setup, group: 'Operate' },
]

function useHashRoute() {
  const get = () => location.hash.replace('#/', '') || 'overview'
  const [route, setRoute] = useState(get)
  useEffect(() => {
    const on = () => setRoute(get())
    addEventListener('hashchange', on)
    return () => removeEventListener('hashchange', on)
  }, [])
  return route
}

export function App() {
  const route = useHashRoute()
  const current = ROUTES.find(r => r.id === route) ?? ROUTES[0]
  const Page = current.el
  return (
    <div className="shell">
      <aside className="side">
        <div className="brand"><span className="logo">◆</span> Sigwell</div>
        <div className="proj">
          <div className="muted small">Project</div>
          <div className="proj-name">Acme Web App <span className="region">US</span></div>
        </div>
        {['Analyze', 'Operate'].map(g => (
          <nav key={g}>
            <div className="nav-g">{g}</div>
            {ROUTES.filter(r => r.group === g).map(r => (
              <a key={r.id} href={`#/${r.id}`} className={r.id === current.id ? 'on' : ''}>
                <span className="nav-i">{r.icon}</span>{r.label}
              </a>
            ))}
          </nav>
        ))}
        <div className="side-foot muted small">Prototype · mock data<br />Swap <code>src/api/client.ts</code> for the real API</div>
      </aside>
      <main className="main"><Page key={current.id} /></main>
    </div>
  )
}
