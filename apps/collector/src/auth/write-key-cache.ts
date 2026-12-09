import { createDb } from '@analytics/db'
import { KEY_CACHE_MAX_ENTRIES, KEY_CACHE_TTL_MS, type RateTier } from '../limits'
import { checkAuthGuard } from '../rate-limit'

export interface WriteKeyInfo {
  rateTier: RateTier // projects.ingest_rate_tier (T13)
  id: string // "key_01JE…" -> StoredEvent.ingest.writeKeyId
  projectId: string // "prj_…" -> StoredEvent.projectId
  kind: 'write' | 'server'
  environment: 'production' | 'staging' | 'development' // -> StoredEvent.environment
  allowedOrigins: string[] // [] = any origin
  expiresAt: number | null // epoch ms
  revokedAt: number | null // epoch ms
  hmacSecret: string // projects.hmac_secret (T12). Never log, return or store it.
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
  // LEFT JOIN: pat rows have project_id NULL (callers reject them by kind) and must still resolve.
  const row = await createDb(env.DB)
    .selectFrom('api_keys as k')
    .leftJoin('projects as p', 'p.id', 'k.project_id')
    .select([
      'k.id',
      'k.project_id',
      'k.kind',
      'k.environment',
      'k.allowed_origins',
      'k.expires_at',
      'k.revoked_at',
      'p.ingest_rate_tier',
      'p.hmac_secret',
    ])
    .where('k.hash', '=', hash)
    // Soft-deleted project -> not found (401). pat rows have no project (p.* NULL) and pass.
    .where('p.deleted_at', 'is', null)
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
    rateTier: row.ingest_rate_tier ?? 'standard', // NULL only for pat rows (no project)
    hmacSecret: row.hmac_secret ?? '', // NULL only for pat rows
  }
}

/** The per-IP unknown-key guard tripped before any D1 read (T13); answer 429. */
export interface AuthGuardLimited {
  limited: true
  retryAfterSec: number
}

/**
 * Cached lookup of an api_keys row by sha256 hash (60 s TTL, negative results cached too).
 * Throws when D1 fails; nothing is cached in that case.
 * On a cache miss only, and when `ip` is given, the per-IP guard runs first (cache hits, incl.
 * negative ones, cost no D1 read and are never counted). Fails open if the limiter is down.
 */
export async function lookupWriteKey(
  env: Pick<Env, 'DB' | 'ENVIRONMENT' | 'INGEST_AUTH_RL'>,
  hash: string,
  now: () => number = Date.now,
  ip: string | null = null,
): Promise<CachedKey | AuthGuardLimited> {
  const t = now()
  const hit = cache.get(hash)
  if (hit && t - hit.fetchedAt < KEY_CACHE_TTL_MS) return hit.entry
  if (ip !== null) {
    const guard = await checkAuthGuard(ip, env)
    if (!guard.ok) return { limited: true, retryAfterSec: guard.retryAfterSec }
  }
  const entry = await queryKey(env, hash)
  cache.delete(hash)
  if (cache.size >= KEY_CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next()
    if (!oldest.done) cache.delete(oldest.value)
  }
  cache.set(hash, { entry, fetchedAt: t })
  return entry
}
