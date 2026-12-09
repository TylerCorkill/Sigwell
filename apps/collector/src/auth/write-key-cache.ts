import { createDb } from '@analytics/db'
import { KEY_CACHE_MAX_ENTRIES, KEY_CACHE_TTL_MS } from '../limits'

export interface WriteKeyInfo {
  id: string // "key_01JE…" -> StoredEvent.ingest.writeKeyId
  projectId: string // "prj_…" -> StoredEvent.projectId
  kind: 'write' | 'server'
  environment: 'production' | 'staging' | 'development' // -> StoredEvent.environment
  allowedOrigins: string[] // [] = any origin
  expiresAt: number | null // epoch ms
  revokedAt: number | null // epoch ms
}

/** A row that exists but violates the schema contract: fail closed (401) and log. */
export interface CorruptKey {
  corrupt: true
  id: string
}

/** null = not found. `kind` is not narrowed: callers reject anything but write/server (e.g. pat). */
export type CachedKey = (Omit<WriteKeyInfo, 'kind'> & { kind: string }) | CorruptKey | null

interface Slot {
  entry: CachedKey
  fetchedAt: number
}

const cache = new Map<string, Slot>()

export function clearWriteKeyCache(): void {
  cache.clear()
}

const ENVIRONMENTS: readonly string[] = ['production', 'staging', 'development']

function parseOrigins(raw: string | null): string[] | null {
  if (raw === null) return []
  try {
    const v: unknown = JSON.parse(raw)
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null
  } catch {
    return null
  }
}

async function queryKey(env: Pick<Env, 'DB'>, hash: string): Promise<CachedKey> {
  const row = await createDb(env.DB)
    .selectFrom('api_keys')
    .select([
      'id',
      'project_id',
      'kind',
      'environment',
      'allowed_origins',
      'expires_at',
      'revoked_at',
    ])
    .where('hash', '=', hash)
    .limit(1)
    .executeTakeFirst()
  if (!row) return null
  const allowedOrigins = parseOrigins(row.allowed_origins)
  if (allowedOrigins === null || !ENVIRONMENTS.includes(row.environment)) {
    return { corrupt: true, id: row.id }
  }
  return {
    id: row.id,
    projectId: row.project_id ?? '', // NULL only for pat rows, which callers reject by kind
    kind: row.kind,
    environment: row.environment,
    allowedOrigins,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
  }
}

/**
 * Cached lookup of an api_keys row by sha256 hash (60 s TTL, negative results cached too).
 * Throws when D1 fails; nothing is cached in that case.
 */
export async function lookupWriteKey(
  env: Pick<Env, 'DB'>,
  hash: string,
  now: () => number = Date.now,
): Promise<CachedKey> {
  const t = now()
  const hit = cache.get(hash)
  if (hit && t - hit.fetchedAt < KEY_CACHE_TTL_MS) return hit.entry
  const entry = await queryKey(env, hash)
  cache.delete(hash)
  if (cache.size >= KEY_CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next()
    if (!oldest.done) cache.delete(oldest.value)
  }
  cache.set(hash, { entry, fetchedAt: t })
  return entry
}
