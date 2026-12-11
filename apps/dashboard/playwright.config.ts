import { readFileSync } from 'node:fs'
import { defineConfig, devices } from '@playwright/test'

// .env.e2e.local (git-ignored) holds CLERK_PUBLISHABLE_KEY, VITE_CLERK_PUBLISHABLE_KEY, CLERK_SECRET_KEY.
try {
  for (const line of readFileSync('.env.e2e.local', 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line)
    if (m && !line.trim().startsWith('#') && process.env[m[1]!] === undefined) {
      process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, '')
    }
  }
} catch {
  // no file: CI provides the variables
}

// `pnpm test:visual` runs the browser in the Playwright Docker image, which reaches the host's
// `vite preview` through PW_BASE_URL; vite then has to listen on every interface (--host).
const visual = process.env.DASHBOARD_VISUAL === '1'

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  // One baseline per screenshot, no OS suffix: they are only generated and compared in Docker.
  snapshotPathTemplate: '{testDir}/__screenshots__/{arg}{ext}',
  use: { baseURL: process.env.PW_BASE_URL ?? 'http://localhost:4173' },
  // Runs against `vite preview` (the production bundle), started by Playwright itself.
  webServer: {
    command: `pnpm build && pnpm preview --port 4173 --strictPort${visual ? ' --host' : ''}`,
    url: 'http://localhost:4173',
    reuseExistingServer: !process.env.CI,
  },
  projects: [
    { name: 'setup', testMatch: /global\.setup\.ts/ },
    {
      name: 'chromium',
      testIgnore: /global\.setup\.ts/,
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['setup'],
    },
  ],
})
