import { batchContext } from './context'
import type { Batch } from './queue'

/** What to do with a batch after a send attempt. Decided from response fields only (07 §6 #7). */
export type Decision =
  | { k: 'ok'; rejected: Array<{ code?: string; message?: string }>; warnings: unknown[] }
  | { k: 'split' }
  | { k: 'halt'; code: string }
  | { k: 'drop'; code: string }
  | { k: 'retry'; afterSec?: number }

export const batchUrl = (host: string): string => `${host}/v1/batch`

/** BatchRequest body. `writeKey` is added for sendBeacon, which cannot set headers. */
export function buildBody(b: Batch, attempt: number, beaconKey?: string): string {
  return JSON.stringify({
    sentAt: new Date().toISOString(),
    attempt,
    ...(beaconKey ? { writeKey: beaconKey } : {}),
    context: batchContext(),
    batch: b.events,
  })
}

export const authHeader = (writeKey: string): string => 'Basic ' + btoa(writeKey + ':')

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined

export async function post(host: string, writeKey: string, body: string): Promise<Decision> {
  let res: Response
  try {
    res = await fetch(batchUrl(host), {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: authHeader(writeKey) },
      body,
    })
  } catch {
    return { k: 'retry' }
  }
  let json: Record<string, unknown> | null = null
  try {
    const j = await res.json()
    if (j && typeof j === 'object') json = j as Record<string, unknown>
  } catch {
    /* not JSON */
  }
  return decide(res.status, res.headers.get('Retry-After'), json)
}

/** The response table of T22 §8, in order. Never branches on `error.code`. */
export function decide(
  status: number,
  retryAfter: string | null,
  json: Record<string, unknown> | null,
): Decision {
  if (status === 200) {
    const rejected = Array.isArray(json?.rejected) ? json.rejected : []
    const warnings = Array.isArray(json?.warnings) ? json.warnings : []
    return { k: 'ok', rejected, warnings }
  }
  const err =
    json && json.error && typeof json.error === 'object'
      ? (json.error as Record<string, unknown>)
      : null
  const code = typeof err?.code === 'string' ? err.code : String(status)
  if (err?.split === true) return { k: 'split' }
  if (status === 401 || status === 403) return { k: 'halt', code }
  if (err?.retryable === false) return { k: 'drop', code }
  if (err?.retryable === true) return { k: 'retry', afterSec: num(err.retryAfterSec) }
  if (status >= 500 || status === 429) {
    const h = retryAfter === null || retryAfter.trim() === '' ? NaN : Number(retryAfter)
    return { k: 'retry', afterSec: num(h) }
  }
  return { k: 'drop', code }
}

/** min(30 s, 1 s * 2^(attempt-1)) with 0.5x..1.5x jitter; server hints win, capped at 1 h. */
export function backoff(attempt: number, afterSec?: number): number {
  const d = Math.min(30_000, 1000 * 2 ** (attempt - 1)) * (0.5 + Math.random())
  return afterSec === undefined ? d : Math.max(d, Math.min(afterSec, 3600) * 1000)
}
