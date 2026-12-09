// T32: pulls Cloudflare usage for one load-run window and prints a JSON summary.
//   pnpm --filter @analytics/scripts cf-metrics -- --from 2026-12-09T10:00:00Z --to 2026-12-09T11:00:00Z \
//        [--ae-new-events <acceptedNew from the results JSON>] [--introspect <GraphQLTypeName>]
// Env (scripts/load/.env): CF_ACCOUNT_ID, CF_ANALYTICS_TOKEN (Account Analytics: Read),
// CF_COLLECTOR_SCRIPT, CF_QUERY_SCRIPT, AE_DATASET, LOAD_PROJECT_ID, R2_BUCKET.
// Optional: CF_DO_NAMESPACE_ID (durableObjectsPeriodicGroups has no scriptName filter, so it is
// filtered by namespace when given; otherwise it covers every DO namespace of the account).
//
// STATUS: written without an account. The GraphQL queries below follow Cloudflare's published
// dataset names; field names were NOT confirmed against the live schema. On the first real run use
// --introspect to check a type (e.g. --introspect AccountWorkersInvocationsAdaptiveFilter_InputObject),
// fix any field that errors, and keep the final queries here. Each dataset is queried on its own and
// reports its own error, so one wrong field does not hide the others.
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const GQL = 'https://api.cloudflare.com/client/v4/graphql'
const DO_GB = 0.125 // 128 MB per object

// ---- final queries (keep in sync with what ran) --------------------------------------------

export const QUERIES = {
  workers: /* GraphQL */ `
    query ($account: String!, $script: String!, $from: Time!, $to: Time!) {
      viewer {
        accounts(filter: { accountTag: $account }) {
          workersInvocationsAdaptive(
            limit: 100
            filter: { scriptName: $script, datetime_geq: $from, datetime_leq: $to }
          ) {
            dimensions {
              status
            }
            sum {
              requests
              errors
              subrequests
            }
            quantiles {
              cpuTimeP50
              cpuTimeP99
            }
          }
        }
      }
    }
  `,
  doInvocations: /* GraphQL */ `
    query ($account: String!, $script: String!, $from: Time!, $to: Time!) {
      viewer {
        accounts(filter: { accountTag: $account }) {
          durableObjectsInvocationsAdaptiveGroups(
            limit: 100
            filter: { scriptName: $script, datetime_geq: $from, datetime_leq: $to }
          ) {
            dimensions {
              status
            }
            sum {
              requests
              errors
            }
            quantiles {
              wallTimeP50
              wallTimeP99
            }
          }
        }
      }
    }
  `,
  doPeriodic: /* GraphQL */ `
    query ($account: String!, $from: Time!, $to: Time!) {
      viewer {
        accounts(filter: { accountTag: $account }) {
          durableObjectsPeriodicGroups(
            limit: 1000
            filter: { datetime_geq: $from, datetime_leq: $to }
          ) {
            dimensions {
              namespaceId
            }
            sum {
              activeTime
              cpuTime
              rowsRead
              rowsWritten
            }
          }
        }
      }
    }
  `,
  doStorage: /* GraphQL */ `
    query ($account: String!, $from: Date!, $to: Date!) {
      viewer {
        accounts(filter: { accountTag: $account }) {
          durableObjectsStorageGroups(limit: 100, filter: { date_geq: $from, date_leq: $to }) {
            dimensions {
              date
            }
            max {
              storedBytes
            }
          }
        }
      }
    }
  `,
  r2: /* GraphQL */ `
    query ($account: String!, $bucket: String!, $from: Time!, $to: Time!) {
      viewer {
        accounts(filter: { accountTag: $account }) {
          r2OperationsAdaptiveGroups(
            limit: 1000
            filter: { bucketName: $bucket, datetime_geq: $from, datetime_leq: $to }
          ) {
            dimensions {
              actionType
            }
            sum {
              requests
            }
          }
        }
      }
    }
  `,
} as const

const CLASS_A = new Set([
  'ListBuckets',
  'PutBucket',
  'ListObjects',
  'ListObjectsV2',
  'PutObject',
  'CopyObject',
  'CompleteMultipartUpload',
  'CreateMultipartUpload',
  'ListMultipartUploads',
  'UploadPart',
  'UploadPartCopy',
  'ListParts',
  'PutBucketEncryption',
  'PutBucketCors',
  'PutBucketLifecycleConfiguration',
  'LifecycleStorageTierTransition',
])
const FREE = new Set([
  'DeleteObject',
  'DeleteBucket',
  'DeleteMultipartUpload',
  'AbortMultipartUpload',
])

export function classifyR2(
  rows: { dimensions: { actionType: string }; sum: { requests: number } }[],
): { classA: number; classB: number; byAction: Record<string, number> } {
  let classA = 0
  let classB = 0
  const byAction: Record<string, number> = {}
  for (const r of rows) {
    const a = r.dimensions.actionType
    const n = r.sum.requests
    byAction[a] = (byAction[a] ?? 0) + n
    if (FREE.has(a)) continue
    if (CLASS_A.has(a)) classA += n
    else classB += n
  }
  return { classA, classB, byAction }
}

/** GB-seconds from DO activeTime (microseconds) at 128 MB per object. */
export const gbSeconds = (activeTimeMicros: number): number => (activeTimeMicros / 1e6) * DO_GB

// ---- plumbing ----------------------------------------------------------------------------------

async function gql<T>(
  token: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<T> {
  const res = await fetch(GQL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  })
  const body = (await res.json()) as { data?: T; errors?: { message: string }[] }
  if (!res.ok || body.errors?.length) {
    throw new Error(body.errors?.map((e) => e.message).join('; ') ?? `HTTP ${res.status}`)
  }
  return body.data as T
}

type Acct<K extends string> = { viewer: { accounts: Record<K, unknown[]>[] } }
/* eslint-disable @typescript-eslint/no-explicit-any -- rows are untyped GraphQL JSON */
const rowsOf = <K extends string>(d: Acct<K>, k: K): any[] =>
  (d.viewer.accounts[0]?.[k] ?? []) as any[]
/* eslint-enable @typescript-eslint/no-explicit-any */

async function attempt<T>(f: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await f()
  } catch (e) {
    return { error: String(e instanceof Error ? e.message : e) }
  }
}

async function aeCount(
  account: string,
  token: string,
  dataset: string,
  project: string,
  fromMs: number,
  toMs: number,
): Promise<unknown> {
  const sql = `SELECT SUM(_sample_interval) AS points FROM ${dataset} WHERE index1 = '${project.replaceAll("'", '')}' AND double6 BETWEEN ${fromMs} AND ${toMs}`
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`,
    { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: sql },
  )
  const text = await res.text()
  if (!res.ok) throw new Error(`AE SQL ${res.status}: ${text.slice(0, 300)}`)
  return JSON.parse(text)
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== '--'),
    options: {
      from: { type: 'string' },
      to: { type: 'string' },
      'ae-new-events': { type: 'string' },
      introspect: { type: 'string' },
    },
  })
  const env = process.env
  const need = (k: string): string => {
    const v = env[k]
    if (!v) {
      console.error(`set ${k} (scripts/load/.env)`)
      process.exit(2)
    }
    return v
  }
  const account = need('CF_ACCOUNT_ID')
  const token = need('CF_ANALYTICS_TOKEN')

  if (values.introspect) {
    const d = await gql<{ __type: unknown }>(
      token,
      `query ($n: String!) { __type(name: $n) { name fields { name } inputFields { name } } }`,
      { n: values.introspect },
    )
    console.log(JSON.stringify(d.__type, null, 2))
    return
  }
  if (!values.from || !values.to) {
    console.error('usage: cf-metrics --from <ISO> --to <ISO>')
    process.exit(2)
  }
  const from = new Date(values.from).toISOString()
  const to = new Date(values.to).toISOString()
  const hours = (Date.parse(to) - Date.parse(from)) / 3_600_000
  const collector = need('CF_COLLECTOR_SCRIPT')
  const query = need('CF_QUERY_SCRIPT')
  const bucket = need('R2_BUCKET')
  const project = need('LOAD_PROJECT_ID')
  const dataset = need('AE_DATASET')
  const win = { from, to }

  const workers = (script: string) =>
    attempt(async () => {
      const rows = rowsOf(
        await gql<Acct<'workersInvocationsAdaptive'>>(token, QUERIES.workers, {
          account,
          script,
          ...win,
        }),
        'workersInvocationsAdaptive',
      )
      const byStatus: Record<string, number> = {}
      let requests = 0
      let errors = 0
      let p50 = 0
      let p99 = 0
      for (const r of rows) {
        byStatus[r.dimensions.status] = (byStatus[r.dimensions.status] ?? 0) + r.sum.requests
        requests += r.sum.requests
        errors += r.sum.errors
        p50 = Math.max(p50, r.quantiles.cpuTimeP50)
        p99 = Math.max(p99, r.quantiles.cpuTimeP99)
      }
      // quantiles are microseconds; the max across status groups is a conservative bound
      return { requests, errors, byStatus, cpuTimeP50Ms: p50 / 1000, cpuTimeP99Ms: p99 / 1000 }
    })

  const out = {
    window: { from, to, hours },
    collector: await workers(collector),
    query: await workers(query),
    durableObjectInvocations: await attempt(async () => {
      const rows = rowsOf(
        await gql<Acct<'durableObjectsInvocationsAdaptiveGroups'>>(token, QUERIES.doInvocations, {
          account,
          script: query,
          ...win,
        }),
        'durableObjectsInvocationsAdaptiveGroups',
      )
      return {
        requests: rows.reduce((a, r) => a + r.sum.requests, 0),
        errors: rows.reduce((a, r) => a + r.sum.errors, 0),
        wallTimeP99Us: Math.max(0, ...rows.map((r) => r.quantiles.wallTimeP99)),
      }
    }),
    durableObjectPeriodic: await attempt(async () => {
      let rows = rowsOf(
        await gql<Acct<'durableObjectsPeriodicGroups'>>(token, QUERIES.doPeriodic, {
          account,
          ...win,
        }),
        'durableObjectsPeriodicGroups',
      )
      if (env.CF_DO_NAMESPACE_ID)
        rows = rows.filter((r) => r.dimensions.namespaceId === env.CF_DO_NAMESPACE_ID)
      const activeTime = rows.reduce((a, r) => a + r.sum.activeTime, 0)
      return {
        namespaceFilter: env.CF_DO_NAMESPACE_ID ?? 'none (all namespaces of the account)',
        activeTimeMicros: activeTime,
        gbSeconds: gbSeconds(activeTime),
        cpuTimeMicros: rows.reduce((a, r) => a + r.sum.cpuTime, 0),
        sqliteRowsRead: rows.reduce((a, r) => a + r.sum.rowsRead, 0),
        sqliteRowsWritten: rows.reduce((a, r) => a + r.sum.rowsWritten, 0),
      }
    }),
    durableObjectStorage: await attempt(async () => {
      const rows = rowsOf(
        await gql<Acct<'durableObjectsStorageGroups'>>(token, QUERIES.doStorage, {
          account,
          from: from.slice(0, 10),
          to: to.slice(0, 10),
        }),
        'durableObjectsStorageGroups',
      )
      return { maxStoredBytes: Math.max(0, ...rows.map((r) => r.max.storedBytes)) }
    }),
    r2: await attempt(async () =>
      classifyR2(
        rowsOf(
          await gql<Acct<'r2OperationsAdaptiveGroups'>>(token, QUERIES.r2, {
            account,
            bucket,
            ...win,
          }),
          'r2OperationsAdaptiveGroups',
        ),
      ),
    ),
    analyticsEngine: await attempt(async () => ({
      newEventsFromLoadResults: values['ae-new-events'] ? Number(values['ae-new-events']) : null,
      sqlSumSampleInterval: await aeCount(
        account,
        token,
        dataset,
        project,
        Date.parse(from),
        Date.parse(to),
      ),
    })),
  }
  console.log(JSON.stringify(out, null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main()
