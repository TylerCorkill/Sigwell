import type { Ctx } from './types'

const CF_RAY = /^[0-9a-f]{16}(-[A-Z]{3})?$/

/** cf-ray when well-formed (set by Cloudflare's edge), else a UUID. Client X-Request-Id is never trusted. */
export function pickRequestId(headers: Headers): string {
  const ray = headers.get('cf-ray')
  return ray !== null && CF_RAY.test(ray) ? ray : crypto.randomUUID()
}

export function getRequestId(ctx: Pick<Ctx, 'requestId'>): string {
  return ctx.requestId
}
