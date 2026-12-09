import { env } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: import('@cloudflare/vitest-pool-workers').D1Migration[]
    }
  }
}

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
