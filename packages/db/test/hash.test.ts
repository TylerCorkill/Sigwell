import { expect, it } from 'vitest'
import { randomBase62, randomHex, sha256Hex } from '../src'

it('sha256Hex', async () => {
  expect(await sha256Hex('abc')).toBe(
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  )
})

it('randomHex', () => {
  expect(randomHex(32)).toMatch(/^[0-9a-f]{64}$/)
})

it('randomBase62', () => {
  expect(randomBase62(32)).toMatch(/^[A-Za-z0-9]{32}$/)
})
