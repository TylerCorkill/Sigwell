import { expect, it } from 'vitest'
import { newId } from '../src'

it('formats ids', () => {
  expect(newId('pp')).toMatch(/^pp_[0-9A-HJKMNP-TV-Z]{26}$/)
  const id = newId('prj')
  expect(id).toMatch(/^prj_[0-9A-HJKMNP-TV-Z]{26}$/)
  expect(id).toMatch(/^prj_[0-9A-Za-z]{10,40}$/)
})

it('makes 10,000 unique ids', () => {
  const s = new Set<string>()
  for (let i = 0; i < 10000; i++) s.add(newId('key'))
  expect(s.size).toBe(10000)
})

it('sorts the time part in order', async () => {
  const a = newId('prj').slice(4, 14)
  await new Promise((r) => setTimeout(r, 3))
  const b = newId('prj').slice(4, 14)
  expect(a < b).toBe(true)
})
