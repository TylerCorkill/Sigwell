// Bundle size budget (T23 section 8). Fails when exceeded and prints the actual sizes.
//   wasm  pkg/sigwell_charts_bg.wasm                 <= 150 KB gzip (hard ceiling for the whole renderer: 350 KB)
//   js    pkg/sigwell_charts.js glue + src/** bundled <= 32 KB gzip (minified by Vite, react external)
// Raising a budget needs a note in the PR; never above the 350 KB ceiling for wasm.
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const WASM_BUDGET_KB = 150
const JS_BUDGET_KB = 32 // T26: was 15; the overlay, card and format code add ~11 KB (see README)
const kb = (n) => n / 1024

const wasmPath = join(root, 'pkg/sigwell_charts_bg.wasm')
if (!existsSync(wasmPath)) {
  console.error('pkg/sigwell_charts_bg.wasm missing: run `pnpm build:wasm` first')
  process.exit(1)
}
const wasmGz = gzipSync(readFileSync(wasmPath), { level: 9 }).length

const result = await build({
  root,
  configFile: false,
  logLevel: 'silent',
  build: {
    write: false,
    minify: true,
    assetsInlineLimit: 0,
    // App mode (not `lib`): lib mode inlines the .wasm as base64 into the glue.
    rollupOptions: {
      input: join(root, 'src/index.ts'),
      preserveEntrySignatures: 'exports-only',
      external: ['react', 'react-dom', 'react/jsx-runtime'],
    },
  },
})
const outputs = (Array.isArray(result) ? result : [result]).flatMap((r) => r.output)
let jsGz = 0
for (const o of outputs) {
  if (o.type === 'chunk') {
    const n = gzipSync(o.code, { level: 9 }).length
    if (process.env.SIZE_VERBOSE) console.log(`  ${o.fileName}: ${(n / 1024).toFixed(1)} KB gzip`)
    jsGz += n
  }
}

console.log(`wasm  ${kb(wasmGz).toFixed(1)} KB gzip (budget ${WASM_BUDGET_KB} KB)`)
console.log(`js    ${kb(jsGz).toFixed(1)} KB gzip (budget ${JS_BUDGET_KB} KB)`)

const failures = []
if (kb(wasmGz) > WASM_BUDGET_KB) failures.push(`wasm over budget (${WASM_BUDGET_KB} KB gzip)`)
if (kb(jsGz) > JS_BUDGET_KB) failures.push(`js over budget (${JS_BUDGET_KB} KB gzip)`)
if (failures.length > 0) {
  console.error('check-size failed: ' + failures.join('; '))
  process.exit(1)
}
console.log('check-size: ok')
