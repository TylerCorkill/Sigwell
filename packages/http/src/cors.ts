import { withHeaders } from './json'
import type { Middleware } from './types'

/** Public, cookie-less collector CORS: any origin, never credentials. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function cors(opts?: { maxAgeSec?: number }): Middleware<any, any> {
  const maxAge = String(opts?.maxAgeSec ?? 86400)
  return async (ctx, next) => {
    const { request } = ctx
    if (request.method === 'OPTIONS' && request.headers.has('Access-Control-Request-Method')) {
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type, Content-Encoding',
          'Access-Control-Max-Age': maxAge,
        },
      })
    }
    const res = await next()
    if (res.status === 101) return res
    return withHeaders(res, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'Retry-After, X-Request-Id',
    })
  }
}
