import { json, Router } from '@analytics/http'
import {
  handleClerkWebhook,
  requireAuth,
  requireOrigin,
  WEBHOOK_PATH,
  type AuthState,
} from '@analytics/auth'

export { LiveDO } from './live-do'

// Every /api/* route: requireOrigin() (global, non-GET) -> requireAuth() (session + per-user rate limit)
// -> requireRole(min, getProjectId) on project routes. The webhook is public (Svix signature only).
// T19/T20/T21/T33 add their routes here with those middleware.
const app = new Router<Env, AuthState>()
app.use(requireOrigin())

app.get('/api/healthz', () => json({ ok: true, service: 'query' }))
app.get('/api/me', requireAuth(), (ctx) => json({ ok: true, userId: ctx.state.auth?.userId }))
app.post(WEBHOOK_PATH, (ctx) =>
  handleClerkWebhook(ctx.request, ctx.env, ctx.exec as ExecutionContext),
)

export default {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
} satisfies ExportedHandler<Env>
