// T32: load data-loss check. Counts the rows of one load run in the Parquet archive of its receive
// day and compares them with what the collector acknowledged (acceptedNew in the results JSON).
//   pnpm --filter @analytics/scripts verify-archive -- --dt 2026-12-09 --run-id load_20261209_ab12cd34 \
//        --results scripts/load/results/2026-12-09T10-00-00.000Z.json
// Reads r2://$R2_BUCKET/archive/project_id=$LOAD_PROJECT_ID/dt=<dt>/ with a DuckDB R2 secret
// (R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, CF_ACCOUNT_ID from scripts/load/.env; read-only token).
// --local-dir <dir> reads _manifest.json and the Parquet files from a folder instead (offline check).
// Run it by hand after 01:30 UTC on the day after the run. Exit 1 when the check fails.
import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { DuckDBInstance } from '@duckdb/node-api'

export interface Verdict {
  pass: boolean
  interrupted: boolean
  note: string
}

/** Pass rule from the ticket: distinct ids == acceptedNew; interrupted runs allow the unacked ones too. */
export function judge(
  distinct: number,
  acceptedNew: number,
  unackedEvents: number,
  interrupted: boolean,
): Verdict {
  if (!interrupted) {
    return {
      pass: distinct === acceptedNew,
      interrupted,
      note: distinct === acceptedNew ? 'distinct messageIds equal acceptedNew' : 'MISMATCH',
    }
  }
  const pass = distinct >= acceptedNew && distinct <= acceptedNew + unackedEvents
  return {
    pass,
    interrupted,
    note: `run was interrupted: unacked events may or may not be stored, allowed ${acceptedNew}..${acceptedNew + unackedEvents}`,
  }
}

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`

interface Manifest {
  files: { path: string; events: number }[]
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== '--'),
    options: {
      dt: { type: 'string' },
      'run-id': { type: 'string' },
      results: { type: 'string' },
      project: { type: 'string', default: process.env.LOAD_PROJECT_ID },
      'local-dir': { type: 'string' },
    },
  })
  const { dt, 'run-id': runId, results, project, 'local-dir': localDir } = values
  if (!dt || !runId || !results || !project) {
    console.error(
      'usage: verify-archive --dt <day> --run-id <load_run_id> --results <results.json> [--local-dir <dir>]',
    )
    process.exit(2)
  }
  const res = JSON.parse(readFileSync(results, 'utf8')) as {
    acceptedNew: number
    unackedEvents: number
    interrupted: boolean
    loadRunId?: string
  }
  if (res.loadRunId && res.loadRunId !== runId) {
    console.error(`results file is for ${res.loadRunId}, not ${runId}`)
    process.exit(2)
  }

  const conn = await (await DuckDBInstance.create(':memory:')).connect()
  const rows = async (sql: string) =>
    (await conn.runAndReadAll(sql)).getRowObjectsJson() as Record<string, string>[]

  let prefix: string
  if (localDir) {
    prefix = localDir
  } else {
    const { R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, CF_ACCOUNT_ID } = process.env
    if (!R2_BUCKET || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !CF_ACCOUNT_ID) {
      console.error('set R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, CF_ACCOUNT_ID')
      process.exit(2)
    }
    await conn.run('INSTALL httpfs; LOAD httpfs;')
    await conn.run(
      `CREATE SECRET (TYPE r2, KEY_ID ${q(R2_ACCESS_KEY_ID)}, SECRET ${q(R2_SECRET_ACCESS_KEY)}, ACCOUNT_ID ${q(CF_ACCOUNT_ID)})`,
    )
    prefix = `r2://${R2_BUCKET}/archive/project_id=${project}/dt=${dt}`
  }

  const manifest = JSON.parse(
    (await rows(`SELECT content FROM read_text(${q(prefix + '/_manifest.json')})`))[0]!.content!,
  ) as Manifest
  const files = manifest.files.map((f) =>
    localDir ? join(localDir, basename(f.path)) : `r2://${process.env.R2_BUCKET}/${f.path}`,
  )
  const list = `[${files.map(q).join(', ')}]`
  // identify rows carry the tag in traits (the wire identify call has no properties)
  const [r] = await rows(
    `SELECT count(*) AS n, count(DISTINCT messageId) AS d FROM read_parquet(${list})
      WHERE json_extract_string(properties, '$.load_run_id') = ${q(runId)}
         OR json_extract_string(traits, '$.load_run_id') = ${q(runId)}`,
  )
  const manifestEvents = manifest.files.reduce((a, f) => a + f.events, 0)
  const distinct = Number(r!.d)
  const verdict = judge(distinct, res.acceptedNew, res.unackedEvents, res.interrupted)
  console.log(
    JSON.stringify(
      {
        dt,
        runId,
        parquetFiles: files.length,
        rowsWithRunId: Number(r!.n),
        distinctMessageIds: distinct,
        manifestEvents,
        acceptedNew: res.acceptedNew,
        unackedEvents: res.unackedEvents,
        ...verdict,
      },
      null,
      2,
    ),
  )
  conn.closeSync()
  process.exit(verdict.pass ? 0 : 1)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main()
