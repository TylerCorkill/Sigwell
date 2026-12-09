import type { Router } from '@analytics/http'
import {
  projectFromParam,
  projectFromQuery,
  requireAuth,
  requireRole,
  type AuthState,
} from '@analytics/auth'
import { handleEventNames } from './event-names'
import { handleQuery } from './query'

/** T19 routes with the T17 chain: requireAuth (session + per-user rate limit) -> requireRole('viewer'). */
export function registerQueryRoutes(app: Router<Env, AuthState>): void {
  app.post(
    '/api/query',
    requireAuth(),
    requireRole('viewer', (req) => projectFromQuery(req)),
    handleQuery,
  )
  app.get(
    '/api/projects/:projectId/event-names',
    requireAuth(),
    requireRole('viewer', (_req, params) => projectFromParam(params)),
    handleEventNames,
  )
}
