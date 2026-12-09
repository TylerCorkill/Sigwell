// T32: copies the IIFE build of @analytics/sdk-web into the fixtures dir (git-ignored).
import { copyFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const src = join(here, '../../../packages/sdk-web/dist/pulse.iife.js')
if (!existsSync(src)) {
  console.error(
    'packages/sdk-web/dist/pulse.iife.js missing: run pnpm --filter @analytics/sdk-web build',
  )
  process.exit(1)
}
copyFileSync(src, join(here, '../fixtures/pulse.iife.js'))
console.log('copied pulse.iife.js to tests/e2e/fixtures/')
