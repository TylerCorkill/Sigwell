export { authenticate } from './session'
export {
  resolveRole,
  roleRank,
  PROJECT_ID_RE,
  projectFromParam,
  projectFromQuery,
  projectFromArchivePath,
} from './roles'
export {
  requireAuth,
  requireRole,
  requireOrigin,
  checkOrigin,
  checkRateLimit,
  WEBHOOK_PATH,
} from './middleware'
export { handleClerkWebhook } from './webhook'
export type { WebhookEnv, LiveDoNamespace } from './webhook'
export type {
  AuthContext,
  AuthEnv,
  AuthState,
  ProjectAccess,
  RevokeApi,
  Role,
  SessionEnv,
} from './types'
