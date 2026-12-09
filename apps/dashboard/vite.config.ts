import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  return {
    plugins: [react(), tailwindcss()],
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
    // T08 uploads the maps to Sentry and deletes them before deploy.
    build: { sourcemap: 'hidden' as const },
    test: {
      environment: 'jsdom',
      include: ['src/**/*.test.{ts,tsx}'],
      setupFiles: ['./src/test-setup.ts'],
    },
  }
})
