import { expect, it } from 'vitest'
import { parseJsonArray, toJsonArray } from '../src'

it('parseJsonArray', () => {
  expect(parseJsonArray('["https://a.example"]')).toEqual(['https://a.example'])
  expect(parseJsonArray(null)).toEqual([])
  expect(parseJsonArray('[]')).toEqual([])
  for (const bad of ['{"a":1}', '[1]', 'nope']) {
    expect(() => parseJsonArray(bad)).toThrow('invalid JSON array')
  }
})

it('toJsonArray', () => {
  expect(toJsonArray([])).toBeNull()
  expect(toJsonArray(null)).toBeNull()
  expect(toJsonArray(['a'])).toBe('["a"]')
})
