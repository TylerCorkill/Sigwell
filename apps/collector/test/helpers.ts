import { env } from 'cloudflare:workers'
import { sha256Hex } from '@analytics/db'
import { createApp } from '../src/index'
import type { BatchInput, RunPipeline } from '../src/pipeline'
import { clearWriteKeyCache } from '../src/auth/write-key-cache'

export const PROJECT_ID = 'prj_01JDEV0000000000000000TEST'
export const WRITE_KEY = 'wk_live_TestKeyAbcdefghij0123456789'
export const URL_BATCH = 'https://ingest.example.com/v1/batch'

export interface KeyRow {
  id: string
  key: string
  kind?: 'write' | 'server' | 'pat'
  environment?: string
  allowedOrigins?: string | null
  expiresAt?: number | null
  revokedAt?: number | null
}

export async function resetDb(): Promise<void> {
  clearWriteKeyCache()
  await env.DB.prepare('DELETE FROM api_keys').run()
  await env.DB.prepare('DELETE FROM projects').run()
  await env.DB.prepare(
    'INSERT INTO projects (id, name, hmac_secret, created_by, created_at) VALUES (?, ?, ?, ?, ?)',
  )
    .bind(PROJECT_ID, 'Test', 'a'.repeat(64), 'user_test', 1)
    .run()
}

export async function insertKey(k: KeyRow): Promise<void> {
  const kind = k.kind ?? 'write'
  await env.DB.prepare(
    `INSERT INTO api_keys (id, kind, project_id, user_id, hash, display_key, key_prefix, environment,
       allowed_origins, created_at, expires_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, 1, ?, ?)`,
  )
    .bind(
      k.id,
      kind,
      kind === 'pat' ? null : PROJECT_ID,
      kind === 'pat' ? 'user_test' : null,
      await sha256Hex(k.key),
      k.key.slice(0, 12),
      k.environment ?? 'production',
      k.allowedOrigins ?? null,
      k.expiresAt ?? null,
      k.revokedAt ?? null,
    )
    .run()
}

export const basic = (key: string, suffix = ':') => `Basic ${btoa(key + suffix)}`

export function makeEvent(i = 0, extra: Record<string, unknown> = {}) {
  return { type: 'track', event: `e${i}`, messageId: `m${i}`, ...extra }
}

export function fakePipeline() {
  const calls: BatchInput[] = []
  const run: RunPipeline = async (input) => {
    calls.push(input)
    return Response.json({ ok: true })
  }
  return { calls, run }
}

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext

export function makeApp(run: RunPipeline, now?: () => number) {
  const app = createApp({ runPipeline: run, now })
  return (req: Request) => app.fetch(req, env as unknown as Env, ctx)
}

export function post(
  body: BodyInit | null,
  headers: Record<string, string> = {},
  url = URL_BATCH,
): Request {
  return new Request(url, { method: 'POST', body, headers })
}

export async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}
