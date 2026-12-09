import { defineConfig } from 'vitest/config'

// TS logic only (pickBackend order and cache, poisoning) with the WASM module mocked.
// Browser/GPU behaviour is covered by `wasm-pack test` and Playwright (demo/e2e).
export default defineConfig({
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
})
