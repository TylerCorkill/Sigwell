// Spike helper (T16): realistic StoredEvent rows cycled from packages/spec/examples/stored with
// fresh ids and timestamps spread over one UTC day. Shared by the Node bench and the workerd spike worker.
import type { StoredEvent } from '@analytics/spec'
import ex1 from '../../../packages/spec/examples/stored/01-page.json'
import ex2 from '../../../packages/spec/examples/stored/02-track.json'
import ex3 from '../../../packages/spec/examples/stored/03-identify.json'
import ex4 from '../../../packages/spec/examples/stored/04-group.json'
import ex5 from '../../../packages/spec/examples/stored/05-server-track.json'
import ex6 from '../../../packages/spec/examples/stored/06-late-mobile-screen.json'
import ex7 from '../../../packages/spec/examples/stored/07-import.json'

const BASE = [ex1, ex2, ex3, ex4, ex5, ex6, ex7].map((e) => {
  const c = structuredClone(e) as Record<string, unknown>
  delete c.$comment
  return c
})

export function syntheticRows(count: number, day = '2026-12-08'): StoredEvent[] {
  const dayStart = Date.parse(`${day}T00:00:00.000Z`)
  const out: StoredEvent[] = []
  for (let i = 0; i < count; i++) {
    const r = structuredClone(BASE[i % BASE.length]!)
    r.messageId = crypto.randomUUID()
    r.timestamp = new Date(dayStart + Math.floor((i * 86_400_000) / count)).toISOString()
    r.anonymousId = `anon-${i % 5000}`
    out.push(r as unknown as StoredEvent)
  }
  return out
}
