// Secrets are not in wrangler.toml, so `wrangler types` does not emit them. Keep in sync with
// apps/query/.dev.vars.example and `wrangler secret put` (see packages/auth/README.md).
interface Env {
  CLERK_SECRET_KEY: string
  CLERK_JWT_KEY: string
  CLERK_WEBHOOK_SECRET: string
}
