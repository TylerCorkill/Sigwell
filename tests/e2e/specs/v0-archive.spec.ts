// T32: archive check. No browser. The real alarm archives the previous receive day at 00:05 UTC,
// which a test can't wait for, so this drives T16's debug RPCs through POST /api/__e2e/archive.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { checkArchiveManifest } from '@analytics/spec/validators'
import {
  archiveDay,
  Duck,
  INGEST_URL,
  PROJECT_ID,
  r2Download,
  sqlStr,
  utcDay,
} from '../setup/lib.ts'

const EVENTS = 200

// Playwright requires an object pattern as the first argument, even when no fixture is used.
// eslint-disable-next-line no-empty-pattern
test('archive: 200 seeded events become one Parquet part with manifest and metadata', async ({}, testInfo) => {
  const writeKey = process.env.E2E_WRITE_KEY
  expect(writeKey, 'E2E_WRITE_KEY must be set').toBeTruthy()

  // Make sure the project's LiveDO is bound to E2E_PROJECT_ID (debugSeedDay otherwise binds the
  // example project). One real event through the collector does that; it is today's data, which
  // the alarm never archives.
  const now = new Date().toISOString()
  const bind = await fetch(`${INGEST_URL}/v1/batch`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${writeKey}:`).toString('base64'),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      sentAt: now,
      batch: [
        {
          type: 'track',
          messageId: randomUUID(),
          timestamp: now,
          anonymousId: 'anon_e2e_archive',
          event: 'e2e_archive_bind',
        },
      ],
    }),
  })
  expect(bind.status).toBe(200)

  const day = utcDay(-1)
  const { seed, runs } = await archiveDay(PROJECT_ID, day, EVENTS)
  expect(seed).toEqual({ batches: 10, events: EVENTS })
  const ours = runs.filter((r) => r.day === day && r.events > 0)
  expect(ours.length).toBeGreaterThan(0)
  expect(ours.reduce((n, r) => n + r.events, 0)).toBe(EVENTS)
  expect(runs.at(-1)?.done).toBe(true)

  const dir = testInfo.outputPath('archive')
  const prefix = `archive/project_id=${PROJECT_ID}/dt=${day}/`
  const manifest = JSON.parse(
    readFileSync(await r2Download(prefix + '_manifest.json', dir), 'utf8'),
  )
  expect(checkArchiveManifest(manifest)).toBe(true)
  expect(manifest.schemaVersion).toBe(1)
  expect(manifest.dt).toBe(day)
  expect(manifest.projectId).toBe(PROJECT_ID)

  // With a clean state (always in CI) there is exactly one file. A local state that already holds
  // an archive for this day gets a further part: check the newest manifest entry then.
  const file = manifest.files.at(-1)
  expect(file.path.startsWith(prefix)).toBe(true)
  if (process.env.CI) expect(manifest.files).toHaveLength(1)
  const parquet = await r2Download(file.path, dir)
  testInfo.annotations.push({ type: 'parquet', description: parquet })

  const duck = await Duck.open()
  try {
    const f = sqlStr(parquet)
    const [counts] = await duck.rows(
      `SELECT count(*) AS n, count(DISTINCT messageId) AS d FROM read_parquet(${f})`,
    )
    expect(counts).toEqual({ n: String(EVENTS), d: String(EVENTS) })
    expect(file.events).toBe(EVENTS) // manifest files[].events == Parquet row count

    const types = new Map(
      (await duck.rows(`DESCRIBE SELECT * FROM read_parquet(${f})`)).map((r) => [
        String(r.column_name),
        String(r.column_type),
      ]),
    )
    expect(types.get('messageId')).toBe('VARCHAR')
    expect(types.get('event')).toBe('VARCHAR')
    expect(types.get('timestamp')).toMatch(/^TIMESTAMP/) // DuckDB shows TIMESTAMP WITH TIME ZONE
    expect(types.get('ingest')).toMatch(/^STRUCT\(/)
    expect(types.get('enriched')).toMatch(/^STRUCT\(/)
    expect(types.get('properties')).toBe('VARCHAR')

    const kv = new Set(
      (await duck.rows(`SELECT decode(key) AS k FROM parquet_kv_metadata(${f})`)).map((r) =>
        String(r.k),
      ),
    )
    for (const k of ['row_schema_version', 'enrichment_version', 'writer']) {
      expect(kv.has(k), `parquet key-value metadata has ${k}`).toBe(true)
    }
  } finally {
    duck.close()
  }
})
