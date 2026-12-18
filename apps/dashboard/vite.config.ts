import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// T31: the dashboard hosts T22's IIFE build itself (script-tag snippet). The file name carries the
// SDK version and a hash of the bytes, so the immutable cache in public/_headers is always safe.
const SDK_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../packages/sdk-web')
const SDK_IIFE = resolve(SDK_DIR, 'dist/pulse.iife.js')
const MISSING_MESSAGE =
  'packages/sdk-web/dist/pulse.iife.js not found: run pnpm --filter @analytics/sdk-web build (Turbo does this before the dashboard build)'
const MISSING_FILE = 'analytics-web-missing.iife.js'

export function sdkScriptFile(): { file: string; found: boolean } {
  if (!existsSync(SDK_IIFE)) return { file: MISSING_FILE, found: false }
  const version = (
    JSON.parse(readFileSync(resolve(SDK_DIR, 'package.json'), 'utf8')) as {
      version: string
    }
  ).version
  const hash = createHash('sha256').update(readFileSync(SDK_IIFE)).digest('hex').slice(0, 8)
  return { file: `analytics-web-${version}-${hash}.iife.js`, found: true }
}

function sdkScriptPlugin(
  sdk: { file: string; found: boolean },
  command: 'build' | 'serve',
): Plugin {
  let warned = false
  return {
    name: 'sigwell-sdk-script',
    config() {
      if (!sdk.found && command === 'build') throw new Error(MISSING_MESSAGE)
    },
    configureServer(server) {
      if (!sdk.found && !warned) {
        warned = true
        server.config.logger.warn(`[sigwell-sdk-script] ${MISSING_MESSAGE}`)
      }
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? '').split('?')[0]
        if (req.method !== 'GET' || path !== `/sdk/${sdk.file}`) return next()
        if (!sdk.found) {
          res.statusCode = 404
          res.setHeader('Content-Type', 'text/plain')
          res.end(MISSING_MESSAGE)
          return
        }
        res.statusCode = 200
        res.setHeader('Content-Type', 'text/javascript')
        res.setHeader('Access-Control-Allow-Origin', '*')
        res.end(readFileSync(SDK_IIFE))
      })
    },
    closeBundle() {
      if (command !== 'build' || !sdk.found) return
      const outDir = resolve(process.cwd(), 'dist/sdk')
      mkdirSync(outDir, { recursive: true })
      copyFileSync(SDK_IIFE, resolve(outDir, sdk.file))
    },
  }
}

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const sdk = sdkScriptFile()
  return {
    plugins: [react(), tailwindcss(), sdkScriptPlugin(sdk, command)],
    define: { SDK_SCRIPT_FILE: JSON.stringify(sdk.file) },
    server: {
      port: 5173,
      proxy: {
        // The Query Worker owns /api/* in production (same hostname). `changeOrigin: false` keeps
        // the `Origin: http://localhost:5173` header (T17 authorizedParties).
        '/api': {
          target: env.VITE_API_PROXY_TARGET || 'http://localhost:8788',
          ws: true,
          changeOrigin: false,
        },
      },
    },
    // `pnpm test:visual`: the browser in the Playwright Docker image loads the preview through
    // host.docker.internal, which Vite's host check blocks unless it is listed.
    preview: process.env.DASHBOARD_VISUAL === '1' ? { allowedHosts: ['host.docker.internal'] } : {},
    // T08 uploads the maps to Sentry and deletes them before deploy.
    build: { sourcemap: 'hidden' as const },
    test: {
      environment: 'jsdom',
      include: ['src/**/*.test.{ts,tsx}'],
      setupFiles: ['./src/test-setup.ts'],
    },
  }
})
