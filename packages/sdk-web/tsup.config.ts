import { readFileSync } from 'node:fs'
import { defineConfig } from 'tsup'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string
}
const define = { __SDK_VERSION__: JSON.stringify(pkg.version) }

export default defineConfig([
  {
    entry: { index: 'src/index.ts', snippet: 'src/snippet.ts' },
    format: ['esm'],
    target: 'es2020',
    // The types-only @analytics/spec import in index.d.ts is inlined by scripts/fix-dts.mjs.
    dts: true,
    splitting: false,
    define,
  },
  {
    entry: { 'pulse.iife': 'src/index.ts' },
    format: ['iife'],
    globalName: 'PulseAnalytics',
    target: 'es2020',
    minify: true,
    define,
    outExtension: () => ({ js: '.js' }),
  },
])
