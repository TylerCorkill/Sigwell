import type { D1Migration } from '@cloudflare/vitest-pool-workers'

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[]
      /** JSON JWK of the key whose public half is CLERK_JWT_KEY (see vitest.config.ts). */
      TEST_PRIVATE_JWK: string
    }
  }
}
export {}
