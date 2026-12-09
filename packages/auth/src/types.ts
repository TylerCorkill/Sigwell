import type { D1Like, Role } from '@analytics/db'
import type { RateLimitBinding } from '@analytics/http'

export type { Role }

/** Who the caller is. `kind` leaves room for T43's personal access tokens. */
export interface AuthContext {
  kind: 'session'
  /** Clerk user id, `user_...` */
  userId: string
  /** Clerk session id, `sess_...` */
  sessionId: string
}

/** Set by `requireRole`. */
export interface ProjectAccess {
  projectId: string
  role: Role
}

/** Per-request bag (`ctx.state`) the middleware fills in. */
export interface AuthState extends Record<string, unknown> {
  auth?: AuthContext
  project?: ProjectAccess
}

/** The vars and secrets session verification needs. */
export interface SessionEnv {
  /** Exactly the dashboard origin, no trailing slash. Clerk `authorizedParties` and the only allowed `Origin`. */
  APP_ORIGIN: string
  CLERK_SECRET_KEY: string
  CLERK_PUBLISHABLE_KEY: string
  /** PEM public key ("API keys" > "Show JWT public key"). Makes verification networkless. */
  CLERK_JWT_KEY: string
}

/** Env of the routes guarded by the middleware. */
export interface AuthEnv extends SessionEnv {
  DB: D1Like // structural, so each app's generated D1Database is accepted
  API_RATE_LIMITER?: RateLimitBinding
}

/** `LiveDOApi.revoke` (added to packages/spec by T15); declared locally until that is merged. */
export interface RevokeApi {
  revoke(userId: string): Promise<{ closed: number }>
}
