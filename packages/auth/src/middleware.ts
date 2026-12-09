import { createDb } from '@analytics/db'
import {
  checkOrigin as httpCheckOrigin,
  jsonError,
  rateLimit,
  type Ctx,
  type Middleware,
} from '@analytics/http'
import { authenticate } from './session'
import { PROJECT_ID_RE, resolveRole, roleRank } from './roles'
import type { AuthEnv, AuthState, Role, SessionEnv } from './types'

export const WEBHOOK_PATH = '/api/webhooks/clerk'

const unauthorized = () =>
  jsonError({ status: 401, code: 'unauthorized', message: 'sign in required' })
const forbidden = () => jsonError({ status: 403, code: 'forbidden', message: 'forbidden' })
const invalidProject = () =>
  jsonError({ status: 400, code: 'invalid_project', message: 'project id missing or malformed' })

/** 403 `origin_not_allowed` for a non-GET/HEAD/OPTIONS request whose Origin is not exactly APP_ORIGIN; else null. */
export function checkOrigin(
  request: Request,
  env: Pick<SessionEnv, 'APP_ORIGIN'>,
): Response | null {
  return httpCheckOrigin(request, [env.APP_ORIGIN])
}

/** 429 `rate_limited` (Retry-After: 60) when the per-user limiter says no; else null. Fails open without the binding. */
export function checkRateLimit(
  env: Pick<AuthEnv, 'API_RATE_LIMITER'>,
  userId: string,
): Promise<Response | null> {
  return rateLimit(env.API_RATE_LIMITER, `user:${userId}`, { retryAfterSec: 60 })
}

/**
 * Global middleware: Origin check on every non-GET `/api/*` request except the Clerk webhook.
 * Register it with `app.use(...)` so it runs before any route middleware (step 1).
 */
export function requireOrigin(): Middleware<SessionEnv, AuthState> {
  return (ctx, next) => {
    const p = ctx.url.pathname
    if (!p.startsWith('/api/') || p === WEBHOOK_PATH) return next()
    return checkOrigin(ctx.request, ctx.env) ?? next()
  }
}

/**
 * Steps 2 and 3: valid Clerk session (401 otherwise), then the per-user rate limit (429).
 * Puts `auth` on `ctx.state`. Pass `{ rateLimit: false }` to skip the limiter.
 */
export function requireAuth(opts: { rateLimit?: boolean } = {}): Middleware<AuthEnv, AuthState> {
  return async (ctx, next) => {
    const auth = await authenticate(ctx.request, ctx.env)
    if (!auth) return unauthorized()
    ctx.state.auth = auth
    if (opts.rateLimit !== false) {
      const limited = await checkRateLimit(ctx.env, auth.userId)
      if (limited) return limited
    }
    return next()
  }
}

/** Step 4: caller needs at least `minRole` on the project that `getProjectId` picks from the URL (never the body). */
export function requireRole(
  minRole: Role,
  getProjectId: (request: Request, params: Record<string, string>) => string | null,
): Middleware<AuthEnv, AuthState> {
  return async (ctx: Ctx<AuthEnv, AuthState>, next) => {
    const auth = ctx.state.auth
    if (!auth) return unauthorized() // requireAuth() missing before requireRole()
    const projectId = getProjectId(ctx.request, ctx.params)
    if (projectId === null || !PROJECT_ID_RE.test(projectId)) return invalidProject()
    const role = await resolveRole(createDb(ctx.env.DB), auth.userId, projectId)
    if (role === null || roleRank(role) < roleRank(minRole)) return forbidden()
    ctx.state.project = { projectId, role }
    return next()
  }
}
