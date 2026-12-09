import type { WriteKeyInfo } from './auth/write-key-cache'

export type RateLimitResult = { ok: true } | { ok: false; response: Response }

/** Stub: T13 implements the per-key rate limit and the 429 response. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function checkRateLimit(_key: WriteKeyInfo, _env: Env): Promise<RateLimitResult> {
  return { ok: true }
}
