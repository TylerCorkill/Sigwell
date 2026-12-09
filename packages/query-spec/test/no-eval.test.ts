import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'generated', 'validators')

describe('generated validators contain no dynamic code execution', () => {
  it.each(readdirSync(dir).filter((f) => f.endsWith('.ts')))('%s', (f) => {
    const src = readFileSync(join(dir, f), 'utf8')
    expect(src).not.toContain('eval(')
    expect(src).not.toContain('new Function')
    expect(src).not.toContain('Function(')
  })
})
