import { cloudflareTest } from '@cloudflare/vitest-pool-workers'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [
    cloudflareTest({
      main: './src/index.ts',
      wrangler: { configPath: './wrangler.toml' },
      // The pooled workerd binary lags the production compatibility_date.
      miniflare: { compatibilityDate: '2026-08-01' },
    }),
  ],
  test: { include: ['test/**/*.test.ts'] },
})
