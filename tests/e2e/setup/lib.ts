// T32: helpers shared by the specs and smoke-local.ts. Plain Node (fetch + DuckDB), no Playwright.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DuckDBInstance } from '@duckdb/node-api'

export const APP_URL = process.env.E2E_APP_URL || 'http://localhost:5173'
export const INGEST_URL = process.env.E2E_INGEST_URL || 'http://localhost:8787'
export const PROJECT_ID = process.env.E2E_PROJECT_ID || 'prj_E2E00000000000000000000A'
/** The Origin the query Worker's requireOrigin() accepts in dev (T03 APP_ORIGIN). */
export const APP_ORIGIN = 'http://localhost:5173'

export function utcDay(offsetDays = 0, now = Date.now()): string {
  return new Date(now + offsetDays * 86_400_000).toISOString().slice(0, 10)
}

/** True between 23:55 and 00:10 UTC: the incoming/dt= folder may change mid-test. */
export function nearMidnightUtc(now = new Date()): boolean {
  const m = now.getUTCHours() * 60 + now.getUTCMinutes()
  return m >= 23 * 60 + 55 || m < 10
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function devApi(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${APP_URL}${path}`, {
    ...init,
    headers: { Origin: APP_ORIGIN, ...(init.headers as Record<string, string> | undefined) },
  })
}

export async function r2List(prefix: string): Promise<string[]> {
  const res = await devApi(`/api/__e2e/r2/list?prefix=${encodeURIComponent(prefix)}`)
  if (!res.ok) throw new Error(`r2/list ${res.status}: ${await res.text()}`)
  return ((await res.json()) as { keys: string[] }).keys
}

/** Fetches one R2 object into `dir` (flat file name derived from the key). Returns the file path. */
export async function r2Download(key: string, dir: string): Promise<string> {
  const res = await devApi(`/api/__e2e/r2/get?key=${encodeURIComponent(key)}`)
  if (!res.ok) throw new Error(`r2/get ${key} ${res.status}`)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, key.replace(/[^A-Za-z0-9._-]/g, '_'))
  writeFileSync(file, Buffer.from(await res.arrayBuffer()))
  return file
}

export interface ArchiveRun {
  day: string | null
  path: string | null
  events: number
  done: boolean
}
export async function archiveDay(
  projectId: string,
  day: string,
  events: number,
): Promise<{ seed: { batches: number; events: number }; runs: ArchiveRun[] }> {
  const res = await devApi('/api/__e2e/archive', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId, day, events }),
  })
  if (!res.ok) throw new Error(`archive ${res.status}: ${await res.text()}`)
  return (await res.json()) as { seed: { batches: number; events: number }; runs: ArchiveRun[] }
}

export class Duck {
  private constructor(private conn: Awaited<ReturnType<DuckDBInstance['connect']>>) {}
  static async open(): Promise<Duck> {
    return new Duck(await (await DuckDBInstance.create(':memory:')).connect())
  }
  async rows(sql: string): Promise<Record<string, unknown>[]> {
    return (await this.conn.runAndReadAll(sql)).getRowObjectsJson() as Record<string, unknown>[]
  }
  close(): void {
    this.conn.closeSync()
  }
}

const sqlStr = (s: string): string => `'${s.replaceAll("'", "''")}'`

/** Number of `incoming/` rows of the e2e project with this run id, read with DuckDB from local files. */
export async function countIncoming(duck: Duck, dir: string, runId: string): Promise<number> {
  const keys = await r2List(`incoming/project_id=${PROJECT_ID}/dt=${utcDay()}/`)
  if (keys.length === 0) return 0
  for (const k of keys) await r2Download(k, dir)
  const rows = await duck.rows(
    `SELECT count(*) AS n FROM read_ndjson(${sqlStr(join(dir, '*.ndjson.gz'))}, columns = {properties: 'JSON'})
      WHERE properties->>'e2e_run_id' = ${sqlStr(runId)}`,
  )
  return Number(rows[0]!.n)
}

/** Waits for the DOM-independent part of step 4: poll every 250 ms for up to 10 s. */
export async function waitForIncoming(
  duck: Duck,
  dir: string,
  runId: string,
  expected: number,
): Promise<number> {
  const deadline = Date.now() + 10_000
  let n = 0
  for (;;) {
    n = await countIncoming(duck, dir, runId)
    if (n >= expected || Date.now() > deadline) return n
    await sleep(250)
  }
}

export { sqlStr }
