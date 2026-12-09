import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers'
import { defineConfig } from 'vitest/config'

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig(async () => {
  // T19: the route tests need the D1 schema (members/projects) for requireRole.
  const migrations = await readD1Migrations(path.join(here, '../../infra/migrations'))
  return {
    plugins: [
      cloudflareTest({
        main: './src/index.ts',
        wrangler: { configPath: './wrangler.toml' },
        // The pooled workerd binary lags the production compatibility_date.
        miniflare: { compatibilityDate: '2026-08-01', bindings: { TEST_MIGRATIONS: migrations } },
      }),
    ],
    test: { include: ['test/**/*.test.ts'], setupFiles: ['./test/setup.ts'] },
  }
})
