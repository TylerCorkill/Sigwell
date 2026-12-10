// Build checks for @analytics/sdk-web: gzip size budget, no runtime imports, global exposed.
import { existsSync, readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import vm from 'node:vm'

const BUDGET = 8 * 1024
const dist = new URL('../dist/', import.meta.url)
if (!existsSync(dist)) {
  console.error('size: dist/ is missing; run `pnpm build` first (turbo runs it before `test`)')
  process.exit(1)
}
let failed = false
const fail = (msg) => {
  console.error('FAIL ' + msg)
  failed = true
}

const iife = readFileSync(new URL('pulse.iife.js', dist), 'utf8')
const gz = gzipSync(iife, { level: 9 }).length
console.log(`pulse.iife.js: ${gz} bytes gzip (budget ${BUDGET})`)
if (gz > BUDGET) fail(`pulse.iife.js is ${gz} bytes gzip, over the ${BUDGET} byte budget`)

for (const f of ['index.js', 'snippet.js']) {
  // Blank out template literals first: the snippet text contains the word `import`.
  const src = readFileSync(new URL(f, dist), 'utf8').replace(/`(?:\\.|[^`\\])*`/g, '``')
  if (
    /^\s*import\s[^;]*?from\s*['"][^'"]+['"]|^\s*import\s*['"]|\brequire\(|\bimport\(/m.test(src)
  ) {
    // Relative imports are wrong too: tsup must bundle everything into the one file.
    fail(`dist/${f} contains an import (the SDK must have zero runtime dependencies)`)
  }
}

try {
  const ctx = vm.createContext({})
  vm.runInContext(iife, ctx)
  if (typeof ctx.PulseAnalytics?.Analytics?.load !== 'function') {
    fail('pulse.iife.js does not expose PulseAnalytics.Analytics.load')
  }
} catch (e) {
  fail('pulse.iife.js threw when evaluated: ' + e)
}

process.exit(failed ? 1 : 0)
