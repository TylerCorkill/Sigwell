import { HttpError, jsonError, withHeaders } from './json'
import { pickRequestId } from './request-id'
import type { Ctx, Handler, Middleware } from './types'

type Seg = { param: string } | { lit: string }
interface Route<E, S> {
  method: string
  segs: Seg[]
  wildcard: boolean
  mw: Middleware<E, S>[]
  handler: Handler<E, S>
}

const ALLOW_ORDER = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']

function compile(path: string): { segs: Seg[]; wildcard: boolean } {
  const bad = (why: string) => new Error(`bad route pattern ${JSON.stringify(path)}: ${why}`)
  if (!path.startsWith('/')) throw bad('must start with /')
  const parts = path.slice(1).split('/')
  const names = new Set<string>()
  const wildcard = parts[parts.length - 1] === '*'
  if (wildcard) parts.pop()
  const segs = parts.map((p): Seg => {
    if (p === '*') throw bad('* only allowed as the last segment')
    if (!p.startsWith(':')) return { lit: p }
    const name = p.slice(1)
    if (!name) throw bad('empty param name')
    if (names.has(name)) throw bad(`duplicate param ${name}`)
    names.add(name)
    return { param: name }
  })
  return { segs, wildcard }
}

/** Raw (still-encoded) param values, or null when the route doesn't match. */
function match<E, S>(r: Route<E, S>, parts: string[]): Record<string, string> | null {
  const n = r.segs.length
  if (r.wildcard ? parts.length <= n : parts.length !== n) return null
  const params: Record<string, string> = {}
  for (let i = 0; i < n; i++) {
    const s = r.segs[i]
    if ('lit' in s) {
      if (s.lit !== parts[i]) return null
    } else {
      if (parts[i] === '') return null
      params[s.param] = parts[i]
    }
  }
  if (r.wildcard) {
    const rest = parts.slice(n).join('/')
    if (rest === '') return null
    params['*'] = rest
  }
  return params
}

function run<E, S>(
  mws: Middleware<E, S>[],
  ctx: Ctx<E, S>,
  last: () => Promise<Response>,
): Promise<Response> {
  const step = async (i: number): Promise<Response> =>
    i < mws.length ? mws[i](ctx, () => step(i + 1)) : last()
  return step(0)
}

type Fns<E, S> = [...Middleware<E, S>[], Handler<E, S>]

export class Router<Env = unknown, State = Record<string, unknown>> {
  private routes: Route<Env, State>[] = []
  private global: Middleware<Env, State>[] = []

  constructor(private opts: { onError?: (err: unknown, ctx: Ctx<Env, State>) => void } = {}) {}

  use(mw: Middleware<Env, State>): this {
    this.global.push(mw)
    return this
  }

  on(method: string, path: string, ...fns: Fns<Env, State>): this {
    const handler = fns.pop() as Handler<Env, State>
    const mw = fns as Middleware<Env, State>[]
    this.routes.push({ method: method.toUpperCase(), ...compile(path), mw, handler })
    return this
  }
  get(path: string, ...fns: Fns<Env, State>) {
    return this.on('GET', path, ...fns)
  }
  post(path: string, ...fns: Fns<Env, State>) {
    return this.on('POST', path, ...fns)
  }
  put(path: string, ...fns: Fns<Env, State>) {
    return this.on('PUT', path, ...fns)
  }
  patch(path: string, ...fns: Fns<Env, State>) {
    return this.on('PATCH', path, ...fns)
  }
  delete(path: string, ...fns: Fns<Env, State>) {
    return this.on('DELETE', path, ...fns)
  }
  options(path: string, ...fns: Fns<Env, State>) {
    return this.on('OPTIONS', path, ...fns)
  }

  fetch = async (request: Request, env: Env, exec: Ctx['exec']): Promise<Response> => {
    const ctx: Ctx<Env, State> = {
      request,
      env,
      exec,
      url: new URL(request.url),
      params: {},
      requestId: pickRequestId(request.headers),
      state: {} as State,
    }
    let res: Response
    try {
      res = await run(this.global, ctx, async () => {
        try {
          return await this.dispatch(ctx)
        } catch (err) {
          return this.fail(err, ctx)
        }
      })
    } catch (err) {
      res = this.fail(err, ctx) // a global middleware threw: no CORS
    }
    if (res.status === 101) return res
    res = withHeaders(res, { 'X-Request-Id': ctx.requestId })
    return request.method === 'HEAD' ? new Response(null, res) : res
  }

  private fail(err: unknown, ctx: Ctx<Env, State>): Response {
    if (err instanceof HttpError) return jsonError(err.spec)
    console.error(
      JSON.stringify({
        requestId: ctx.requestId,
        error: String(err),
        stack: err instanceof Error ? err.stack : undefined,
      }),
    )
    try {
      this.opts.onError?.(err, ctx)
    } catch {
      // a broken hook must not mask the 500
    }
    return jsonError({
      status: 500,
      code: 'internal_error',
      message: 'internal error',
      retryable: true,
      retryAfterSec: 5,
    })
  }

  private async dispatch(ctx: Ctx<Env, State>): Promise<Response> {
    const method = ctx.request.method
    const parts = ctx.url.pathname.slice(1).split('/')
    const want = method === 'HEAD' ? 'GET' : method
    let chosen: Route<Env, State> | undefined
    let raw: Record<string, string> = {}
    const registered = new Set<string>()
    for (const r of this.routes) {
      const p = match(r, parts)
      if (!p) continue
      registered.add(r.method)
      if (!chosen && r.method === want) {
        chosen = r
        raw = p
      }
    }
    if (registered.size === 0) {
      return jsonError({ status: 404, code: 'not_found', message: 'no route' })
    }
    if (!chosen) {
      const allow = ALLOW_ORDER.filter(
        (m) => m === 'OPTIONS' || registered.has(m) || (m === 'HEAD' && registered.has('GET')),
      ).join(', ')
      if (method === 'OPTIONS')
        return new Response(null, { status: 204, headers: { Allow: allow } })
      const use = ALLOW_ORDER.filter(
        (m) => m !== 'HEAD' && m !== 'OPTIONS' && registered.has(m),
      ).join(', ')
      return jsonError({
        status: 405,
        code: 'method_not_allowed',
        message: `use ${use || 'OPTIONS'}`,
        headers: { Allow: allow },
      })
    }
    for (const k in raw) {
      try {
        ctx.params[k] = k === '*' ? raw[k] : decodeURIComponent(raw[k])
      } catch {
        throw new HttpError({
          status: 400,
          code: 'bad_request',
          message: 'malformed path',
          retryable: false,
        })
      }
    }
    const h = chosen.handler
    return run(chosen.mw, ctx, async () => h(ctx))
  }
}
