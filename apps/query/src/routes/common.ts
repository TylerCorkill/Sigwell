import { HttpError } from '@analytics/http'
import type { ApiKey } from '@analytics/db'
import type { WriteKey } from './projects-types'

export const MAX_BODY_BYTES = 4096
export const MAX_OWNED_PROJECTS = 10
export const MAX_ACTIVE_WRITE_KEYS = 20
export const ENVIRONMENTS = ['production', 'staging', 'development'] as const

export const iso = (ms: number): string => new Date(ms).toISOString()

export function invalidBody(message: string): HttpError {
  return new HttpError({ status: 400, code: 'invalid_body', message })
}

/** Reads a JSON object body (max 4096 bytes, no unknown keys, all of `required` present). */
export async function readObject(
  request: Request,
  required: readonly string[],
): Promise<Record<string, unknown>> {
  const text = await request.text()
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
    throw invalidBody(`body must be at most ${MAX_BODY_BYTES} bytes`)
  }
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    throw invalidBody('body must be JSON')
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidBody('body must be a JSON object')
  }
  const obj = value as Record<string, unknown>
  for (const k of Object.keys(obj)) {
    if (!required.includes(k)) throw invalidBody(`unknown field "${k}"`)
  }
  for (const k of required) {
    if (!(k in obj)) throw invalidBody(`"${k}" is required`)
  }
  return obj
}

/** A string trimmed to 1-80 chars. */
export function nameField(obj: Record<string, unknown>, field = 'name'): string {
  const v = obj[field]
  if (typeof v !== 'string') throw invalidBody(`"${field}" must be a string`)
  const t = v.trim()
  if (t.length < 1 || t.length > 80) throw invalidBody(`"${field}" must be 1 to 80 characters`)
  return t
}

type KeyRow = Pick<
  ApiKey,
  'id' | 'name' | 'environment' | 'display_key' | 'created_at' | 'revoked_at'
>

export const KEY_COLUMNS = [
  'id',
  'name',
  'environment',
  'display_key',
  'created_at',
  'revoked_at',
] as const

export function toWriteKey(r: KeyRow): WriteKey {
  return {
    id: r.id,
    name: r.name ?? '',
    environment: r.environment,
    key: r.display_key ?? '',
    createdAt: iso(r.created_at),
    revokedAt: r.revoked_at === null ? null : iso(r.revoked_at),
  }
}
