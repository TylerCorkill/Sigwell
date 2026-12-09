import { defineConfig } from '@playwright/test'

// Launch args from the ticket: software WebGPU where the runner allows it. If no adapter exists the
// WebGPU-specific cases call test.skip("no WebGPU adapter in this runner"); WebGL2 and `none` always run.
// PW_CHANNEL=chrome uses an installed Chrome instead of Playwright's downloaded Chromium.
const channel = process.env.PW_CHANNEL || undefined

export default defineConfig({
  testDir: 'demo/e2e',
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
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
    { name: 'main', testIgnore: /panic\.spec\.ts/, use: { baseURL: 'http://localhost:5174' } },
    {
      name: 'debug-panic',
      testMatch: /panic\.spec\.ts/,
      use: { baseURL: 'http://localhost:5175' },
    },
  ],
  webServer: [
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
