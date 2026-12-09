import { defineConfig } from '@playwright/test'

// Launch args from the ticket: software WebGPU where the runner allows it. If no adapter exists the
// WebGPU-specific cases call test.skip("no WebGPU adapter in this runner"); WebGL2 and `none` always run.
// PW_CHANNEL=chrome uses an installed Chrome instead of Playwright's downloaded Chromium.
const channel = process.env.PW_CHANNEL || undefined

/** Must equal the pinned `@playwright/test` version in package.json: the visual snapshots are generated and compared
 * only in `mcr.microsoft.com/playwright:v<version>-noble` (see scripts/visual.mjs, `pnpm test:visual`). */
export const PLAYWRIGHT_VERSION = '1.65.2'
export const PLAYWRIGHT_IMAGE = `mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble`

// `pnpm test:visual` serves the demo on the host and runs the browser in the Docker image (PW_BASE_URL).
const externalBase = process.env.PW_BASE_URL

export default defineConfig({
  testDir: 'demo/e2e',
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  // Snapshots live in demo/e2e/__screenshots__/, one platform-independent name per card and backend.
  snapshotPathTemplate: '{testDir}/__screenshots__/{arg}{ext}',
  use: {
    channel,
    launchOptions: {
      args: [
        '--enable-unsafe-webgpu',
        '--enable-features=Vulkan',
        '--use-angle=swiftshader',
        '--use-webgpu-adapter=swiftshader',
        '--ignore-gpu-blocklist',
      ],
    },
  },
  projects: [
    {
      name: 'main',
      testIgnore: /panic\.spec\.ts/,
      use: { baseURL: externalBase ?? 'http://localhost:5174' },
    },
    {
      name: 'debug-panic',
      testMatch: /panic\.spec\.ts/,
      use: { baseURL: 'http://localhost:5175' },
    },
  ],
  webServer: externalBase
    ? undefined
    : [
        {
          command: 'pnpm exec vite demo --port 5174 --strictPort --bypass-lock',
          env: { CHARTS_DEBUG_PKG: '1' }, // the debug build: T24 specs need debug_draw_now / debug_read_pixel / debug_bench
          url: 'http://localhost:5174',
          reuseExistingServer: !process.env.CI,
        },
        {
          command: 'pnpm exec vite demo --port 5175 --strictPort --bypass-lock',
          env: { CHARTS_DEBUG_PKG: '1' },
          url: 'http://localhost:5175',
          reuseExistingServer: !process.env.CI,
        },
      ],
})
