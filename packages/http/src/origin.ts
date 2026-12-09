import { jsonError } from './json'
import type { Ctx, Middleware } from './types'

let warned = false

/** CSRF defence for cookie-authenticated routes: non-GET requests need an exactly matching Origin. */
export function checkOrigin(
  request: Request,
  allowed: readonly (string | null | undefined)[],
): Response | null {
  const m = request.method
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return null
  const list = allowed.filter((o): o is string => typeof o === 'string' && o !== '')
  if (list.length === 0 && !warned) {
    warned = true
    console.error('originCheck: no allowed origins configured')
  }
  const origin = request.headers.get('Origin')
  if (origin !== null && list.includes(origin)) return null
  return jsonError({
    status: 403,
    code: 'origin_not_allowed',
    message: `origin ${origin ?? 'missing'} is not allowed`,
  })
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function originCheck(
  getAllowed: (ctx: Ctx<any>) => readonly (string | null | undefined)[],
  opts?: { skip?: (ctx: Ctx<any>) => boolean },
): Middleware<any, any> {
  return (ctx, next) => {
    if (opts?.skip?.(ctx)) return next()
    return checkOrigin(ctx.request, getAllowed(ctx)) ?? next()
  }
}
