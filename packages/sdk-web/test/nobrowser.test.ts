// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { Analytics } from '../src/index'

describe('no browser (SSR)', () => {
  it('returns a silent no-op instance', async () => {
    const spies = (['error', 'warn', 'log', 'debug', 'info'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    )
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const a = Analytics.load({ writeKey: 'wk_test_00000000000000000001' })
    expect(() => {
      a.track('x')
      a.page()
      a.identify('u')
      a.group('g')
      a.alias('u')
      a.reset()
    }).not.toThrow()
    await expect(a.flush()).resolves.toBeUndefined()
    expect(a.getAnonymousId()).toBe('')
    expect(fetchSpy).not.toHaveBeenCalled()
    for (const s of spies) expect(s).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('logs one debug line only with debug: true', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    Analytics.load({ writeKey: 'wk_test_00000000000000000002', debug: true })
    expect(debug).toHaveBeenCalledWith('[pulse] no browser, SDK disabled')
  })
})
