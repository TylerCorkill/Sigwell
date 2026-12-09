import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers'
import { exportJWK, exportSPKI, generateKeyPair } from 'jose'
import { defineConfig } from 'vitest/config'

const here = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig(async () => {
  const migrations = await readD1Migrations(path.join(here, '../../infra/migrations'))
  // T20: a throwaway Clerk-style key pair. The Worker verifies with the public PEM
  // (CLERK_JWT_KEY, networkless); tests sign session JWTs with the private JWK.
  const pair = await generateKeyPair('RS256', { extractable: true })
  return {
    plugins: [
      cloudflareTest({
        main: './src/index.ts',
        wrangler: { configPath: './wrangler.toml' },
        miniflare: {
          // The pooled workerd binary lags the production compatibility_date.
          compatibilityDate: '2026-08-01',
          bindings: {
            TEST_MIGRATIONS: migrations,
            TEST_PRIVATE_JWK: JSON.stringify(await exportJWK(pair.privateKey)),
            CLERK_JWT_KEY: await exportSPKI(pair.publicKey),
            CLERK_SECRET_KEY: 'sk_test_dummy',
            CLERK_WEBHOOK_SECRET: 'whsec_dGVzdC1zZWNyZXQ=',
            // pk_live-shaped (base64 of "clerk.test$") so Clerk does not demand a dev-browser cookie
            CLERK_PUBLISHABLE_KEY: `pk_live_${btoa('clerk.test$')}`,
          },
        },
      }),
    ],
    test: {
      include: ['test/**/*.test.ts'],
      setupFiles: ['./test/setup.ts'],
      testTimeout: 20_000, // real Miniflare D1/R2/DO I/O; CI runners are slower than laptops
    },
  }
})
