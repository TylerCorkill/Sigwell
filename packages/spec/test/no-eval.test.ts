import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'generated', 'validators')
const files = readdirSync(dir).filter((f) => f.endsWith('.ts'))

describe('generated validators contain no dynamic code execution', () => {
  it('has the 10 validators plus index', () => {
    expect(files).toHaveLength(11)
  })
  it.each(files)('%s', (f) => {
    const src = readFileSync(join(dir, f), 'utf8')
    expect(src).not.toContain('eval(')
    expect(src).not.toContain('new Function')
    expect(src).not.toContain('Function(')
  })
})
