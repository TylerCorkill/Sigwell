import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DuckDBInstance } from '@duckdb/node-api'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { StoredEvent } from '@analytics/spec'
import { encodeParquet } from '../src/live/archive/encode'
import { WRITER_VERSION } from '../src/live/archive/constants'

const EXAMPLES = join(__dirname, '../../../packages/spec/examples/stored')

function examples(): StoredEvent[] {
  return readdirSync(EXAMPLES)
    .filter((f) => /^0[1-6]-.*\.json$/.test(f))
    .sort()
    .map((f) => {
      const row = JSON.parse(readFileSync(join(EXAMPLES, f), 'utf8')) as Record<string, unknown>
      delete row.$comment
      return row as unknown as StoredEvent
    })
}

describe('archive Parquet read back with DuckDB', () => {
  const dir = mkdtempSync(join(tmpdir(), 'archive-duckdb-'))
  const file = join(dir, 'events.parquet')
  let rows: StoredEvent[]
  let conn: Awaited<ReturnType<DuckDBInstance['connect']>>

  const q = async (sql: string) => (await conn.runAndReadAll(sql)).getRowObjectsJson()

  beforeAll(async () => {
    rows = examples()
    const out = encodeParquet(rows)
    expect(out.issues.badRows.size + out.issues.coerced.size + out.issues.unmapped.size).toBe(0)
    writeFileSync(file, out.bytes)
    conn = await (await DuckDBInstance.create(':memory:')).connect()
  })
  afterAll(() => conn?.closeSync())

  it('keeps all rows and message ids', async () => {
    const [r] = await q(`SELECT count(*) AS n, count(DISTINCT messageId) AS d FROM '${file}'`)
    expect(r).toEqual({ n: String(rows.length), d: String(rows.length) })
  })

  it('has the doc 07 §3 column types', async () => {
    const types = new Map(
      (await q(`DESCRIBE SELECT * FROM '${file}'`)).map((r) => [r.column_name, r.column_type]),
    )
    expect(types.get('timestamp')).toBe('TIMESTAMP WITH TIME ZONE')
    expect(types.get('receivedAt')).toBe('TIMESTAMP WITH TIME ZONE')
    expect(types.get('ingest')).toMatch(/^STRUCT\(/)
    expect(types.get('ingest')).toContain('flags VARCHAR[]')
    expect(types.get('enriched')).toMatch(/^STRUCT\(/)
    expect(types.get('properties')).toBe('VARCHAR')
    expect(types.get('context')).toBe('VARCHAR')
    expect(types.get('schemaVersion')).toBe('INTEGER')
    expect(types.get('event')).toBe('VARCHAR')
  })

  it('returns the example values through struct and JSON access', async () => {
    const r = await q(
      `SELECT ingest.geo.country AS country, ingest.geo.asn AS asn, enriched.ua.os AS os,
              enriched.plan.planVersion AS pv, properties->>'path' AS path, properties->>'project_count' AS pc,
              enriched.groups AS groups
         FROM '${file}' WHERE messageId = '01a2562e-eb00-7c7f-97b4-1233624e7bd5'`,
    )
    expect(r).toEqual([
      { country: 'US', asn: '7922', os: 'macOS', pv: 3, path: '/pricing', pc: null, groups: '{}' },
    ])
    const [late] = await q(
      `SELECT properties->>'project_count' AS pc, ingest.geo.country AS c
         FROM '${file}' WHERE event = '$screen'`,
    )
    expect(late).toEqual({ pc: '3', c: expect.any(String) })
  })

  it('writes footer key-value metadata', async () => {
    const kv = new Map(
      (
        await q(`SELECT decode(key) AS k, decode(value) AS v FROM parquet_kv_metadata('${file}')`)
      ).map((r) => [r.k, r.v]),
    )
    expect(kv.get('row_schema_version')).toBe('1')
    expect(kv.get('enrichment_version')).toBe('1')
    expect(kv.get('writer')).toBe(`pulse-live-do hyparquet-writer@${WRITER_VERSION}`)
    const pkg = JSON.parse(
      readFileSync(join(__dirname, '../node_modules/hyparquet-writer/package.json'), 'utf8'),
    ) as { version: string }
    expect(pkg.version).toBe(WRITER_VERSION)
  })

  it('uses ZSTD and is sorted by (event, timestamp)', async () => {
    const codecs = new Set(
      (await q(`SELECT DISTINCT compression FROM parquet_metadata('${file}')`)).map(
        (r) => r.compression,
      ),
    )
    expect([...codecs]).toEqual(['ZSTD'])
    const sorted = await q(`SELECT event, "timestamp"::VARCHAR AS ts FROM '${file}'`)
    const keys = sorted.map((r) => `${String(r.event)}\u0000${String(r.ts)}`)
    expect(keys).toEqual([...keys].sort())
  })

  it('passes the sort check used by scripts/verify-archive.sh', async () => {
    const [r] = await q(
      `SELECT count(*) AS bad FROM (
         SELECT event, "timestamp", lag(event) OVER w AS pe, lag("timestamp") OVER w AS pt
         FROM read_parquet('${file}', file_row_number = true)
         WINDOW w AS (ORDER BY file_row_number)
       ) WHERE pe IS NOT NULL AND (event < pe OR (event = pe AND "timestamp" < pt))`,
    )
    expect(r).toEqual({ bad: '0' })
  })

  it('has min/max statistics on timestamp and the declared row-group sizes', async () => {
    const [m] = await q(
      `SELECT stats_min_value IS NOT NULL AS has_min, stats_max_value IS NOT NULL AS has_max
         FROM parquet_metadata('${file}') WHERE path_in_schema = 'timestamp'`,
    )
    expect(m).toEqual({ has_min: true, has_max: true })
  })

  it('splits into row groups of the configured size', async () => {
    const { limits } = await import('../src/live/archive/constants')
    const saved = limits.rowGroupRows
    limits.rowGroupRows = 2
    try {
      const f2 = join(dir, 'small-groups.parquet')
      writeFileSync(f2, encodeParquet(rows).bytes)
      const groups = await q(
        `SELECT DISTINCT row_group_id, row_group_num_rows FROM parquet_metadata('${f2}') ORDER BY 1`,
      )
      expect(groups.map((g) => g.row_group_num_rows)).toEqual(['2', '2', '2'])
    } finally {
      limits.rowGroupRows = saved
    }
  })

  it('writes null for a bad nullable value and skips a row with a bad required one', async () => {
    const bad = structuredClone(rows[0]!) as unknown as Record<string, unknown>
    bad.messageId = 'bad-1'
    ;((bad.ingest as Record<string, unknown>).geo as Record<string, unknown>).asn = 'x'
    const skipped = structuredClone(rows[1]!) as unknown as Record<string, unknown>
    skipped.messageId = 'bad-2'
    skipped.timestamp = 'not-a-date'
    const out = encodeParquet([bad, skipped] as unknown as StoredEvent[])
    expect(out.stats.events).toBe(1)
    expect([...out.issues.coerced.keys()]).toEqual(['ingest.geo.asn'])
    expect([...out.issues.badRows.keys()]).toEqual(['timestamp'])
    const f3 = join(dir, 'bad.parquet')
    writeFileSync(f3, out.bytes)
    expect(await q(`SELECT ingest.geo.asn AS asn FROM '${f3}'`)).toEqual([{ asn: null }])
  })
})
