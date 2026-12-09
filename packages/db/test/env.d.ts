import type { D1Migration } from '@cloudflare/vitest-pool-workers'

// vitest-pool-workers 0.23 types `env` from `cloudflare:workers` as Cloudflare.Env
// (the older `ProvidedEnv` augmentation of `cloudflare:test` is deprecated).
declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database
      TEST_MIGRATIONS: D1Migration[]
      SEED_SQL: string
    }
  }
}
export {}
