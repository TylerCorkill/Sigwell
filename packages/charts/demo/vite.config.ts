import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'

// CHARTS_DEBUG_PKG=1 serves the `debug-panic` build (pkg-debug/, see `build:wasm:debug-panic`) so the
// panic button and the panic e2e test exist; the normal build never exports __debug_panic.
const debugPkg = process.env.CHARTS_DEBUG_PKG === '1'

export default defineConfig({
  plugins: [react()],
  // `pnpm test:visual` reaches the server from the Playwright Docker container (host.docker.internal).
  server: { allowedHosts: true },
  resolve: {
    alias: debugPkg
      ? [
          {
            find: /^.*\/pkg\/sigwell_charts\.js$/,
            replacement: fileURLToPath(new URL('../pkg-debug/sigwell_charts.js', import.meta.url)),
          },
        ]
      : [],
  },
})
