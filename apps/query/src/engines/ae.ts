// Analytics Engine SQL API client (T19 §3). Maps every upstream failure to an HttpError.
import { HttpError } from '@analytics/http'

export interface AeResponse {
  data: unknown[]
  rows: number | null
}

const unavailable = () =>
  new HttpError({
    status: 503,
    code: 'unavailable',
    message: 'analytics engine unavailable, try again',
    retryable: true,
    retryAfterSec: 5,
  })

const upstream = (retryable: boolean) =>
  new HttpError({
    status: 502,
    code: 'upstream_error',
    message: 'analytics engine error',
    retryable,
  })

export async function runAeSql(
  env: Pick<Env, 'CF_ACCOUNT_ID' | 'CF_AE_API_TOKEN'>,
  sql: string,
): Promise<AeResponse> {
  let res: Response
  try {
    res = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/analytics_engine/sql`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.CF_AE_API_TOKEN}` },
        body: sql,
        signal: AbortSignal.timeout(10_000),
      },
    )
  } catch {
    throw unavailable()
  }
  const status = res.status
  if (status === 429) throw unavailable()
  if (status === 401 || status === 403) {
    console.error(JSON.stringify({ msg: 'ae_token_rejected', status }))
    throw upstream(false)
  }
  const text = await res.text().catch(() => '')
  const fail = (retryable: boolean) => {
    console.error(JSON.stringify({ msg: 'ae_query_failed', status, body: text.slice(0, 500), sql }))
    return upstream(retryable)
  }
  if (status >= 500) throw fail(true)
  if (status >= 400) throw fail(false)
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw fail(true)
  }
  const b = body as { data?: unknown; rows?: unknown } | null
  if (!b || typeof b !== 'object' || !Array.isArray(b.data)) throw fail(true)
  return { data: b.data, rows: typeof b.rows === 'number' ? b.rows : null }
}
