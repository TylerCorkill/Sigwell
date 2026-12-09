// T20: GET /api/live?project=prj_... -> WebSocket upgrade forwarded to the project's LiveDO.
// The DO trusts the user id it is given (T15), so this handler is the gate: Origin, Clerk session,
// rate limit, project membership. Failures after a valid upgrade request are reported inside an
// accepted-and-closed socket (a browser WebSocket cannot read an HTTP error body).
import { authenticate, checkRateLimit, projectFromQuery, resolveRole } from '@analytics/auth'
import { createDb } from '@analytics/db'
import { jsonError, type Handler } from '@analytics/http'
import { createLogger } from '@analytics/obs'
import type { LiveErrorFrame } from '@analytics/spec'
import { LIVE_CLOSE } from '@analytics/spec/live-protocol'

const PROJECT_RE = /^prj_[0-9A-Za-z]{1,64}$/

type Outcome =
  | 'ok'
  | 'upgrade_required'
  | 'bad_request'
  | 'origin_not_allowed'
  | 'unauthorized'
  | 'rate_limited'
  | 'forbidden'
  | 'too_many_connections'
  | 'unavailable'
  | 'project_mismatch'
  | 'internal_error'

interface SocketError {
  code: string
  message: string
  closeCode: number
  retryAfterSec?: number
}

const SOCKET_ERRORS = {
  unauthorized: {
    code: 'unauthorized',
    message: 'sign in required',
    closeCode: LIVE_CLOSE.unauthorized,
  },
  forbidden: {
    code: 'forbidden',
    message: 'not a member of this project',
    closeCode: LIVE_CLOSE.forbidden,
  },
  rate_limited: {
    code: 'rate_limited',
    message: 'too many requests',
    closeCode: LIVE_CLOSE.rateLimited,
    retryAfterSec: 60,
  },
  too_many_connections: {
    code: 'too_many_connections',
    message: 'too many live connections for this user',
    closeCode: LIVE_CLOSE.rateLimited,
    retryAfterSec: 5,
  },
  unavailable: {
    code: 'unavailable',
    message: 'live service unavailable, retry',
    closeCode: LIVE_CLOSE.tryAgainLater,
    retryAfterSec: 5,
  },
  project_mismatch: {
    code: 'project_mismatch',
    message: 'internal routing error',
    closeCode: LIVE_CLOSE.internal,
  },
} satisfies Record<string, SocketError>

/** Accept the upgrade in this Worker, send one `error` frame, close. The client sees the frame first. */
function socketError(e: SocketError): Response {
  const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket]
  server.accept()
  const frame: LiveErrorFrame = {
    v: 1,
    type: 'error',
    code: e.code,
    message: e.message,
    close: true,
    ...(e.retryAfterSec ? { retryAfterSec: e.retryAfterSec } : {}),
  }
  server.send(JSON.stringify(frame))
  server.close(e.closeCode, e.code)
  return new Response(null, { status: 101, webSocket: client })
}

/** Headers for the DO: no credentials, no client-supplied x-pulse-*, the two verified ones set here. */
function doHeaders(request: Request, userId: string, projectId: string): Headers {
  const headers = new Headers(request.headers)
  headers.delete('Cookie')
  headers.delete('Authorization')
  for (const name of [...headers.keys()]) {
    if (name.toLowerCase().startsWith('x-pulse-')) headers.delete(name)
  }
  headers.set('X-Pulse-User-Id', userId)
  headers.set('X-Pulse-Project-Id', projectId)
  return headers
}

/** `error.code` and `error.retryAfterSec` of a DO error response; empty when it is not T15 JSON. */
async function doError(res: Response): Promise<{ code?: string; retryAfterSec?: number }> {
  try {
    const body = (await res.json()) as { error?: { code?: unknown; retryAfterSec?: unknown } }
    const code = body?.error?.code
    const retry = body?.error?.retryAfterSec
    return {
      code: typeof code === 'string' ? code : undefined,
      retryAfterSec: typeof retry === 'number' && retry > 0 ? retry : undefined,
    }
  } catch {
    return {}
  }
}

export const liveHandler: Handler<Env> = async (ctx) => {
  const { request, env } = ctx
  const log = createLogger({ service: 'query', env: env.ENVIRONMENT, requestId: ctx.requestId })
  const started = Date.now()
  const logCtx: { projectId?: string } = {} // filled once the project id validates

  const done = (outcome: Outcome, res: Response): Response => {
    const fields = { ...logCtx, outcome, ms: Date.now() - started }
    if (outcome === 'internal_error' || outcome === 'project_mismatch') {
      log.error('live_upgrade', fields)
    } else {
      log.info('live_upgrade', fields)
    }
    return res
  }
  const fail = (outcome: keyof typeof SOCKET_ERRORS | 'internal_error'): Response =>
    done(
      outcome,
      socketError(SOCKET_ERRORS[outcome === 'internal_error' ? 'unavailable' : outcome]),
    )

  // 1. Upgrade header
  if ((request.headers.get('Upgrade') ?? '').toLowerCase() !== 'websocket') {
    return done(
      'upgrade_required',
      jsonError({
        status: 426,
        code: 'upgrade_required',
        message: 'websocket upgrade required',
        headers: { Upgrade: 'websocket' },
      }),
    )
  }

  // 2. Project id (from the URL only)
  const rawProject = projectFromQuery(request)
  if (rawProject === null || rawProject === '') {
    return done(
      'bad_request',
      jsonError({
        status: 400,
        code: 'bad_request',
        message: 'project query parameter is required',
      }),
    )
  }
  if (!PROJECT_RE.test(rawProject)) {
    return done(
      'bad_request',
      jsonError({ status: 400, code: 'bad_request', message: 'invalid project id' }),
    )
  }
  const projectId = rawProject
  logCtx.projectId = projectId

  // 3. Origin (T17/T06 only check non-GET): exact compare, blocks cross-site WebSocket hijacking
  const origin = request.headers.get('Origin')
  if (origin === null || origin !== env.APP_ORIGIN) {
    return done(
      'origin_not_allowed',
      jsonError({
        status: 403,
        code: 'origin_not_allowed',
        message: `origin ${origin ?? 'missing'} is not allowed`,
      }),
    )
  }

  try {
    // 4. Session
    const auth = await authenticate(request, env)
    if (!auth) return fail('unauthorized')

    // 5. Per-user rate limit
    if ((await checkRateLimit(env, auth.userId)) !== null) return fail('rate_limited')

    // 6. Membership (non-member and unknown project give the same answer)
    const role = await resolveRole(createDb(env.DB), auth.userId, projectId)
    if (role === null) return fail('forbidden')

    // 7. Hand the upgrade to the project's LiveDO
    let res: Response
    try {
      const stub = env.LIVE_DO.get(env.LIVE_DO.idFromName(projectId))
      res = await stub.fetch(
        new Request(request.url, {
          method: 'GET',
          headers: doHeaders(request, auth.userId, projectId),
        }),
      )
    } catch {
      return fail('unavailable')
    }
    if (res.status === 101) return done('ok', res)

    const err = await doError(res)
    if (err.code === 'too_many_connections') {
      return done(
        'too_many_connections',
        socketError({
          ...SOCKET_ERRORS.too_many_connections,
          retryAfterSec: err.retryAfterSec ?? SOCKET_ERRORS.too_many_connections.retryAfterSec,
        }),
      )
    }
    if (err.code === 'project_mismatch') return fail('project_mismatch')
    return fail('unavailable')
  } catch {
    // A T17 function (or D1) threw: report inside the socket, never a JSON 500.
    return fail('internal_error')
  }
}
