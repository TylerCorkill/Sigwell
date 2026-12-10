import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers'

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(here, '../../infra/migrations'))
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './test/wrangler.toml' },
        miniflare: { bindings: { TEST_MIGRATIONS: migrations, TEST_CI: process.env.CI ?? '' } },
      }),
    ],
    test: {
      include: ['test/**/*.test.ts'],
      setupFiles: ['./test/setup.ts'],
      testTimeout: 20_000, // real Miniflare D1/R2/DO I/O; CI runners are slower than laptops
    },
  }
})
