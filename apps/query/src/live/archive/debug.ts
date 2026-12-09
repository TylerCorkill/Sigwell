// Non-production helpers behind LiveDO.debugSeedDay / debugRunAlarm (spike + manual testing).
import ex1 from '../../../../../packages/spec/examples/stored/01-page.json'
import ex2 from '../../../../../packages/spec/examples/stored/02-track.json'
import ex3 from '../../../../../packages/spec/examples/stored/03-identify.json'
import ex4 from '../../../../../packages/spec/examples/stored/04-group.json'
import ex5 from '../../../../../packages/spec/examples/stored/05-server-track.json'
import ex6 from '../../../../../packages/spec/examples/stored/06-late-mobile-screen.json'
import ex7 from '../../../../../packages/spec/examples/stored/07-import.json'

const EXAMPLES: Record<string, unknown>[] = [ex1, ex2, ex3, ex4, ex5, ex6, ex7].map((e) => {
  const copy = structuredClone(e) as Record<string, unknown>
  delete copy.$comment
  return copy
})
const BATCH_SIZE = 20
const DAY_MS = 86_400_000

export function assertDebugAllowed(env: { ENVIRONMENT?: string }): void {
  if (env.ENVIRONMENT === 'production') throw new Error('debug only')
}

async function gzip(text: string): Promise<Uint8Array> {
  const buf = await new Response(
    new Blob([text]).stream().pipeThrough(new CompressionStream('gzip')),
  ).arrayBuffer()
  return new Uint8Array(buf)
}

async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Insert `events` synthetic rows (cycled from examples/stored) as batches of 20 for receive day `day`. */
export async function seedDay(
  sql: SqlStorage,
  day: string,
  events: number,
): Promise<{ batches: number; events: number }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isInteger(events) || events < 0) {
    throw new Error('invalid seed args')
  }
  const exampleProject = EXAMPLES[0]!.projectId as string
  const bound = sql.exec(`SELECT value FROM meta WHERE key = 'project_id'`).toArray()
  const pid = bound.length > 0 ? String(bound[0]!.value) : exampleProject
  if (bound.length === 0) sql.exec(`INSERT INTO meta (key, value) VALUES ('project_id', ?)`, pid)
  const dayStart = Date.parse(`${day}T00:00:00.000Z`)
  const receivedAt = dayStart + DAY_MS / 2
  let batches = 0
  for (let from = 0; from < events; from += BATCH_SIZE) {
    const n = Math.min(BATCH_SIZE, events - from)
    const rows: Record<string, unknown>[] = []
    for (let i = 0; i < n; i++) {
      const row = structuredClone(EXAMPLES[(from + i) % EXAMPLES.length]!)
      row.projectId = pid
      row.messageId = crypto.randomUUID()
      row.receivedAt = new Date(receivedAt).toISOString()
      row.timestamp = new Date(dayStart + Math.floor(((from + i) * DAY_MS) / events)).toISOString()
      rows.push(row)
    }
    const ids = rows.map((r) => r.messageId as string).sort()
    const key = 'sha256:' + (await sha256Hex(ids.join('\n')))
    for (const r of rows) (r.ingest as Record<string, unknown>).batchKey = key
    const gz = await gzip(rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
    sql.exec(
      `INSERT OR IGNORE INTO batches (key, day, received_at, events, gz) VALUES (?,?,?,?,?)`,
      key,
      day,
      receivedAt,
      n,
      gz,
    )
    batches++
  }
  return { batches, events }
}
