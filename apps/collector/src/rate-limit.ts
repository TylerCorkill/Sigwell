import { createLogger } from '@analytics/obs'
import type { WriteKeyInfo } from './auth/write-key-cache'
import { AUTH_GUARD, RATE_TIERS } from './limits'

export type RateLimitResult =
  { ok: true } | { ok: false; limit: number; periodSec: number; retryAfterSec: number }

const BINDINGS = {
  low: 'INGEST_RL_LOW',
  standard: 'INGEST_RL_STANDARD',
  high: 'INGEST_RL_HIGH',
} as const

export type LimiterEnv = Pick<
  Env,
  'ENVIRONMENT' | 'INGEST_RL_LOW' | 'INGEST_RL_STANDARD' | 'INGEST_RL_HIGH' | 'INGEST_AUTH_RL'
>

function warnUnavailable(env: Pick<Env, 'ENVIRONMENT'>, writeKeyId?: string): void {
  createLogger({ service: 'collector', env: env.ENVIRONMENT }).warn('rate_limit_check_failed', {
    writeKeyId,
    errorCode: 'rate_limit_unavailable',
  })
}

/**
 * Per-write-key limit (step 6). The binding counts per Cloudflare location and is eventually
 * consistent (T04 A6): an abuse ceiling, not billing. Fails open if the limiter throws.
 */
export async function checkRateLimit(key: WriteKeyInfo, env: LimiterEnv): Promise<RateLimitResult> {
  const { limit, periodSec } = RATE_TIERS[key.rateTier]
  try {
    // The write-key id (a public row id), never the secret key string.
    const { success } = await env[BINDINGS[key.rateTier]].limit({ key: key.id })
    return success ? { ok: true } : { ok: false, limit, periodSec, retryAfterSec: periodSec }
  } catch {
    warnUnavailable(env, key.id)
    return { ok: true }
  }
}

/**
 * Pre-auth guard, called only right before a D1 key lookup. The IP is only the limiter key:
 * never logged, stored or returned. Fails open.
 */
export async function checkAuthGuard(
  ip: string,
  env: Pick<Env, 'ENVIRONMENT' | 'INGEST_AUTH_RL'>,
): Promise<RateLimitResult> {
  try {
    const { success } = await env.INGEST_AUTH_RL.limit({ key: `ip:${ip}` })
    return success
      ? { ok: true }
      : { ok: false, ...AUTH_GUARD, retryAfterSec: AUTH_GUARD.periodSec }
  } catch {
    warnUnavailable(env)
    return { ok: true }
  }
}
