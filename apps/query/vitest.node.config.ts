import { defineConfig } from 'vitest/config'

// Plain Node tests (no workerd): Parquet files read back with DuckDB. `pnpm --filter @analytics/query test:node`
export default defineConfig({
  test: { include: ['test-node/**/*.test.ts'], environment: 'node', testTimeout: 60_000 },
})
