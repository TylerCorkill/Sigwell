// T32: starts the Workers (local Miniflare), the dashboard (Vite) and the SDK fixture server itself.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import { defineConfig, devices } from '@playwright/test'

const here = path.dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: path.join(here, '.env'), quiet: true })

const ROOT = path.resolve(here, '..', '..')
const APP_URL = process.env.E2E_APP_URL || 'http://localhost:5173'
const reuseExistingServer = !process.env.CI

export default defineConfig({
  testDir: 'specs',
  globalSetup: './setup/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 90_000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: { baseURL: APP_URL, trace: 'retain-on-failure' },
  projects: [
    { name: 'pipeline', testMatch: /v0-pipeline\.spec\.ts/, use: { ...devices['Desktop Chrome'] } },
    // The archive spec runs after the pipeline spec, against the same servers.
    {
      name: 'archive',
      testMatch: /v0-archive\.spec\.ts/,
      dependencies: ['pipeline'],
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'bash tests/e2e/setup/start-workers.sh',
      // Ready only when the collector can reach LiveDO in the query process (503 until then). Waiting
      // for the query Worker alone let the first SDK batch hit a collector whose link to LiveDO was
      // not up yet: "Network connection lost", 503 on a cold start.
      url: 'http://localhost:8787/healthz/do',
      cwd: ROOT,
      reuseExistingServer,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
    },
    {
      command: 'pnpm --filter @analytics/dashboard dev --port 5173 --strictPort',
      url: 'http://localhost:5173',
      cwd: ROOT,
      reuseExistingServer,
      timeout: 120_000,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        VITE_API_PROXY_TARGET: 'http://localhost:8788',
        VITE_CLERK_PUBLISHABLE_KEY: process.env.CLERK_PUBLISHABLE_KEY ?? '',
      },
    },
    {
      // Instead of `pnpm dlx serve`: no package downloaded at test time.
      command: 'node tests/e2e/setup/serve-fixtures.mjs 4173',
      url: 'http://localhost:4173/sdk-page.html',
      cwd: ROOT,
      reuseExistingServer,
      timeout: 120_000,
    },
  ],
})
