// Secrets / deploy-time vars are not in wrangler.toml, so `wrangler types` does not emit them (T08).
interface Env {
  SENTRY_DSN?: string
  SENTRY_RELEASE?: string
  SENTRY_DEBUG_TOKEN?: string
}
