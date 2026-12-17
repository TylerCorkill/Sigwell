import { describe, expect, it } from 'vitest'
import { splitJsonObjects, summariseTail } from './alarm-cpu.ts'

const PROJECT = 'prj_LOAD0000000000000000000A'
const DAY = '2026-12-09'

// SYNTHETIC events in the shape T32 expects from `wrangler tail --format json`. Replace one with a
// real, scrubbed capture after the first load night (ticket T32, alarm-cpu section).
const ev = (ts: number, run: Record<string, unknown>, cpuTime?: number) =>
  JSON.stringify({
    eventTimestamp: ts,
    scriptName: 'pulse-query-preview',
    outcome: 'ok',
    ...(cpuTime === undefined ? {} : { cpuTime }),
    wallTime: 1234,
    event: { alarm: true },
    logs: [
      { level: 'log', timestamp: ts, message: [JSON.stringify({ msg: 'archive_part_done' })] },
      { level: 'log', timestamp: ts, message: [JSON.stringify({ msg: 'archive_run', ...run })] },
    ],
  })

const mine = {
  projectId: PROJECT,
  day: DAY,
  outcome: 'day_done',
  archive_cpu_ms: 410,
  archive_rows: 4000,
  archive_bytes: 300000,
  archive_sql_rows_written: 25,
}

describe('summariseTail', () => {
  const lines = [
    ev(1000, mine, 812.5), // matching run
    ev(2000, { ...mine, projectId: 'prj_other' }, 50), // other project
    ev(3000, { ...mine, outcome: 'idle', day: null }, 1), // idle run
    ev(1000, mine, 812.5), // duplicated line (overlapping tail sessions)
  ].join('\n')

  it('keeps the one matching run and de-duplicates', () => {
    const r = summariseTail(lines, PROJECT, DAY)
    expect(r.runs).toHaveLength(1)
    expect(r.runs[0]).toMatchObject({ outcome: 'day_done', cpuTimeMs: 812.5, source: 'tail' })
    expect(r.totals).toEqual({
      cpuTimeMs: 812.5,
      archive_rows: 4000,
      archive_bytes: 300000,
      archive_sql_rows_written: 25,
    })
    expect(r.maxCpuTimeMs).toBe(812.5)
    expect(r.warnings).toEqual([])
  })

  it('sums several runs and reports the max', () => {
    const r = summariseTail(
      [ev(1, { ...mine, outcome: 'part' }, 100), ev(2, mine, 300)].join('\n'),
      PROJECT,
      DAY,
    )
    expect(r.runs).toHaveLength(2)
    expect(r.totals.cpuTimeMs).toBe(400)
    expect(r.totals.archive_rows).toBe(8000)
    expect(r.maxCpuTimeMs).toBe(300)
  })

  it('marks a run without cpuTime as source none', () => {
    const r = summariseTail(ev(5, mine), PROJECT, DAY)
    expect(r.runs[0]).toMatchObject({ cpuTimeMs: null, source: 'none' })
    expect(r.maxCpuTimeMs).toBeNull()
    expect(r.warnings.join(' ')).toContain('no CPU time')
  })

  it('warns when nothing matches', () => {
    const r = summariseTail(lines, PROJECT, '2026-01-01')
    expect(r.runs).toEqual([])
    expect(r.warnings[0]).toContain('Not measured')
  })

  it('fails on an invocation with two archive_run lines', () => {
    const e = JSON.parse(ev(9, mine, 5)) as { logs: unknown[] }
    e.logs.push(e.logs[1])
    expect(() => summariseTail(JSON.stringify(e), PROJECT, DAY)).toThrow(/2 archive_run lines/)
  })

  it('reads pretty-printed events, as `wrangler tail --format json` writes them', () => {
    // the 2026-12-11 capture: each event spans many lines, and log messages hold braces in strings
    const pretty = [ev(1000, mine, 812.5), ev(2000, { ...mine, projectId: 'prj_other' }, 50)]
      .map((e) => JSON.stringify(JSON.parse(e), null, 4))
      .join('\n')
    const r = summariseTail(pretty, PROJECT, DAY)
    expect(r.runs).toHaveLength(1)
    expect(r.runs[0]!.cpuTimeMs).toBe(812.5)
    expect(r.warnings).toEqual([])
  })
})

describe('splitJsonObjects', () => {
  it('splits one-per-line and multi-line objects, ignoring braces in strings', () => {
    const text = '{"a":"}{"}\n{\n  "b": {"c": "\\"}"}\n}\n'
    expect(splitJsonObjects(text).map((c) => JSON.parse(c) as unknown)).toEqual([
      { a: '}{' },
      { b: { c: '"}' } },
    ])
  })

  it('returns stray text and a cut-off last event as chunks, so they are reported', () => {
    expect(splitJsonObjects('oops\n{"a":1}\n{"b":')).toEqual(['oops', '{"a":1}', '{"b":'])
  })
})
