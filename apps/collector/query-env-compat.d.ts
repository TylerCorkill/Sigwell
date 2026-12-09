// The collector's generated types import the LiveDO class from apps/query/src (for typed RPC on
// LIVE_DO), so tsc type-checks the query Worker's source in the collector's `Env` context.
// These declarations are the query-only bindings/vars/secrets that source needs; the collector
// never reads them. When the query Worker gains a binding and the collector typecheck fails with
// "does not exist on type 'Env'", add it here.
interface Env {
  APP_ORIGIN: string
  CLERK_PUBLISHABLE_KEY: string
  CLERK_SECRET_KEY: string
  CLERK_JWT_KEY: string
  CLERK_WEBHOOK_SECRET: string
  API_RATE_LIMITER: RateLimit
  CF_ACCOUNT_ID: string
  CF_AE_API_TOKEN: string
  AE_DATASET: string
}
