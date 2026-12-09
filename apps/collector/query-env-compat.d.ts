// The collector's generated types import the LiveDO class from apps/query/src (for typed RPC on
// LIVE_DO), so tsc type-checks the query Worker's source in the collector's `Env` context.
// These declarations are the query-only fields that source needs; the collector never reads them.
interface Env {
  APP_ORIGIN: string
  CLERK_PUBLISHABLE_KEY: string
  CLERK_SECRET_KEY: string
  CLERK_JWT_KEY: string
  CLERK_WEBHOOK_SECRET: string
}
