// T32: reads a `wrangler tail --format json` capture of the query Worker and sums the CPU time of
// the LiveDO archive alarm runs of one project and receive day.
//   pnpm --filter @analytics/scripts alarm-cpu -- --tail results/2026-12-10-alarm-tail.jsonl \
//        --project prj_LOAD0000000000000000000A --day 2026-12-09
// Each tail line is one invocation event: { eventTimestamp, scriptName, outcome, cpuTime (ms),
// wallTime, event, logs: [{ level, timestamp, message: [...] }] }. T08's logger writes one JSON
// string per log call, so message[0] is JSON.parse'd and kept when msg === 'archive_run'
// (T16: { msg, projectId, day, outcome, archive_cpu_ms, archive_rows, archive_bytes,
// archive_sql_rows_written }). Runs with outcome 'idle' or no matching day are ignored.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

export interface AlarmRun {
  eventTimestamp: number | string
  outcome: string
  /** Cloudflare's CPU time for the invocation, ms. null when the tail event had none. */
  cpuTimeMs: number | null
  source: 'tail' | 'none'
  archive_cpu_ms: number
  archive_rows: number
  archive_bytes: number
  archive_sql_rows_written: number
}

export interface AlarmCpuResult {
  day: string
  runs: AlarmRun[]
  totals: {
    cpuTimeMs: number
    archive_rows: number
    archive_bytes: number
    archive_sql_rows_written: number
  }
  maxCpuTimeMs: number | null
  warnings: string[]
}

interface TailEvent {
  eventTimestamp?: number | string
  scriptName?: string
  outcome?: string
  cpuTime?: number
  logs?: { message?: unknown[] }[]
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

export function summariseTail(jsonl: string, project: string, day: string): AlarmCpuResult {
  const seen = new Set<string>()
  const runs: AlarmRun[] = []
  const warnings: string[] = []
  for (const line of jsonl.split('\n')) {
    if (line.trim() === '') continue
    let ev: TailEvent
    try {
      ev = JSON.parse(line) as TailEvent
    } catch {
      warnings.push('skipped a line that is not JSON')
      continue
    }
    // overlapping tail sessions after a restart repeat events
    const id = `${ev.eventTimestamp}|${ev.scriptName}`
    if (seen.has(id)) continue
    seen.add(id)

    const matches: Record<string, unknown>[] = []
    for (const log of ev.logs ?? []) {
      const first = log.message?.[0]
      if (typeof first !== 'string') continue
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(first) as Record<string, unknown>
      } catch {
        continue
      }
      if (parsed.msg !== 'archive_run') continue
      if (parsed.projectId !== project || parsed.day !== day || parsed.outcome === 'idle') continue
      matches.push(parsed)
    }
    if (matches.length === 0) continue
    if (matches.length > 1) {
      throw new Error(
        `invocation ${id} has ${matches.length} archive_run lines (T16 writes one per invocation)`,
      )
    }
    const m = matches[0]!
    const cpu = typeof ev.cpuTime === 'number' ? ev.cpuTime : null
    runs.push({
      eventTimestamp: ev.eventTimestamp ?? '',
      outcome: String(m.outcome),
      cpuTimeMs: cpu,
      source: cpu === null ? 'none' : 'tail',
      archive_cpu_ms: num(m.archive_cpu_ms),
      archive_rows: num(m.archive_rows),
      archive_bytes: num(m.archive_bytes),
      archive_sql_rows_written: num(m.archive_sql_rows_written),
    })
  }
  if (runs.length === 0) {
    warnings.push(
      `no archive_run line for project ${project} day ${day}: the row is "Not measured" (check verify-archive.ts to see whether the day was archived)`,
    )
  }
  if (runs.some((r) => r.cpuTimeMs === null)) {
    warnings.push('some runs have no CPU time (source "none"): take it from Workers Logs by hand')
  }
  const cpus = runs.map((r) => r.cpuTimeMs).filter((c): c is number => c !== null)
  const sum = (f: (r: AlarmRun) => number) => runs.reduce((a, r) => a + f(r), 0)
  return {
    day,
    runs,
    totals: {
      cpuTimeMs: Math.round(cpus.reduce((a, c) => a + c, 0) * 1000) / 1000,
      archive_rows: sum((r) => r.archive_rows),
      archive_bytes: sum((r) => r.archive_bytes),
      archive_sql_rows_written: sum((r) => r.archive_sql_rows_written),
    },
    maxCpuTimeMs: cpus.length > 0 ? Math.max(...cpus) : null,
    warnings,
  }
}

function main(): void {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== '--'),
    options: {
      tail: { type: 'string' },
      project: { type: 'string', default: process.env.LOAD_PROJECT_ID },
      day: { type: 'string' },
    },
  })
  if (!values.tail || !values.project || !values.day) {
    console.error('usage: alarm-cpu --tail <jsonl> --project <LOAD_PROJECT_ID> --day <dt>')
    process.exit(2)
  }
  try {
    const result = summariseTail(readFileSync(values.tail, 'utf8'), values.project, values.day)
    console.log(JSON.stringify(result, null, 2))
  } catch (e) {
    console.error(String(e instanceof Error ? e.message : e))
    process.exit(1)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
