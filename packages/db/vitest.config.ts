import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers'

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(here, '../../infra/migrations'))
  const seedSql = fs.readFileSync(path.join(here, '../../infra/seed/dev.sql'), 'utf8')
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './test/wrangler.toml' },
        miniflare: { bindings: { TEST_MIGRATIONS: migrations, SEED_SQL: seedSql } },
      }),
    ],
    test: {
      include: ['test/**/*.test.ts'],
      setupFiles: ['./test/setup.ts'],
    },
  }
})
