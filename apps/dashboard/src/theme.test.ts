import { beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetColorsForTests, colorFor, OTHER_COLOR, SERIES } from './theme'

beforeEach(() => {
  __resetColorsForTests()
  localStorage.clear()
})

describe('colorFor', () => {
  it('is stable across a reload (persisted in localStorage)', () => {
    colorFor('prj_a', 'x')
    const c = colorFor('prj_a', 'signed_up')
    expect(c).toBe(SERIES[1])
    __resetColorsForTests() // simulates a page reload: memory gone, localStorage stays
    expect(colorFor('prj_a', 'signed_up')).toBe(c)
    expect(JSON.parse(localStorage.getItem('pulse.colors.prj_a.event')!)).toEqual({
      x: 0,
      signed_up: 1,
    })
  })

  it('the 9th distinct key is grey', () => {
    for (let i = 0; i < 8; i++) expect(colorFor('prj_a', `e${i}`)).toBe(SERIES[i])
    expect(colorFor('prj_a', 'e8')).toBe('#9c9c9c')
  })

  it('scopes and projects are independent; Other/All are special', () => {
    expect(colorFor('prj_a', 'US', 'country')).toBe(SERIES[0])
    expect(colorFor('prj_a', 'DE', 'country')).toBe(SERIES[1])
    expect(colorFor('prj_b', 'DE', 'country')).toBe(SERIES[0])
    expect(colorFor('prj_a', 'Other')).toBe(OTHER_COLOR)
    expect(colorFor('prj_a', 'All')).toBe(SERIES[0])
  })

  it('survives invalid JSON and a throwing localStorage', () => {
    localStorage.setItem('pulse.colors.prj_a.event', '[1,2')
    expect(colorFor('prj_a', 'a')).toBe(SERIES[0])
    expect(JSON.parse(localStorage.getItem('pulse.colors.prj_a.event')!)).toEqual({ a: 0 })

    __resetColorsForTests()
    localStorage.setItem('pulse.colors.prj_a.event', '"str"')
    expect(colorFor('prj_a', 'a')).toBe(SERIES[0])

    __resetColorsForTests()
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    expect(colorFor('prj_z', 'a')).toBe(SERIES[0])
    expect(colorFor('prj_z', 'b')).toBe(SERIES[1])
    get.mockRestore()
    set.mockRestore()
  })
})
