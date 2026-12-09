import { jsonError } from './json'

export interface RateLimitBinding {
  limit(opts: { key: string }): Promise<{ success: boolean }>
}

let warned = false

/** null = allowed. Fails open when the binding is missing or throws. */
export async function rateLimit(
  binding: RateLimitBinding | undefined,
  key: string,
  opts: { retryAfterSec: number; message?: string },
): Promise<Response | null> {
  if (!binding) {
    if (!warned) {
      warned = true
      console.warn('rate-limit binding missing; not enforcing')
    }
    return null
  }
  try {
    const { success } = await binding.limit({ key })
    if (success) return null
  } catch (err) {
    console.error(`rate-limit binding failed (key ${key.slice(0, 8)}...); allowing: ${String(err)}`)
    return null
  }
  return jsonError({
    status: 429,
    code: 'rate_limited',
    message: opts.message ?? 'rate limit exceeded',
    retryAfterSec: opts.retryAfterSec,
  })
}
