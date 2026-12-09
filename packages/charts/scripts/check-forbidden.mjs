// Fails when the crate or wrapper uses something the renderer must not use (ticket T23, section 8):
//  - crate/Cargo.toml mentions `wgpu` (pulls in naga and glow, blows the size budget)
//  - any file under crate/src or src contains eval(, new Function, setInterval or set_interval
// setTimeout is allowed: it is needed for the 2 s adapter timeout and the 5 s WebGL restore timeout,
// and must not be used for anything else (reviewer check).
/* global console, process */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const problems = []

const cargo = readFileSync(join(root, 'crate/Cargo.toml'), 'utf8')
if (/wgpu/i.test(cargo))
  problems.push('crate/Cargo.toml mentions wgpu (not allowed, see T23 section 1)')

const forbidden = [
  [/\beval\s*\(/, 'eval('],
  [/\bnew\s+Function\b/, 'new Function'],
  [/\bsetInterval\b/, 'setInterval'],
  [/\bset_interval\b/, 'set_interval'],
]

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) yield* walk(p)
    else yield p
  }
}

for (const dir of ['crate/src', 'src']) {
  for (const file of walk(join(root, dir))) {
    if (!/\.(rs|ts|tsx|js|mjs|glsl|wgsl)$/.test(file)) continue
    const lines = readFileSync(file, 'utf8').split('\n')
    lines.forEach((line, i) => {
      for (const [re, label] of forbidden) {
        if (re.test(line)) problems.push(`${relative(root, file)}:${i + 1}: forbidden \`${label}\``)
      }
    })
  }
}

if (problems.length > 0) {
  console.error('check-forbidden failed:\n  ' + problems.join('\n  '))
  process.exit(1)
}
console.log('check-forbidden: ok')
