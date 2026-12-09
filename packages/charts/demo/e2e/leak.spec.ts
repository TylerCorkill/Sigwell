import { expect, test } from '@playwright/test'
import { hasWebGpuAdapter } from './helpers'

for (const backend of ['webgl2', 'webgpu'] as const) {
  test(`mount/unmount x50 leaks no renderer or context (${backend})`, async ({ page }) => {
    test.setTimeout(120_000)
    if (backend === 'webgpu')
      test.skip(!(await hasWebGpuAdapter(page)), 'no WebGPU adapter in this runner')

    const warnings: string[] = []
    page.on('console', (m) => warnings.push(`${m.type()}: ${m.text()}`))
    await page.goto(`/?renderer=${backend}&leak=1`)
    await page.click('#mount50')
    await page.waitForFunction(() => window.__leakDone === true, undefined, { timeout: 100_000 })

    const c = await page.evaluate(() => window.__chartsDebug!)
    expect(c.live_renderers).toBe(0)
    expect(c.contexts_created).toBe(c.contexts_destroyed)
    // StrictMode double-mounts each chart, so 50 mounts create at least 50 contexts.
    expect(c.contexts_created).toBeGreaterThanOrEqual(50)
    expect(warnings.filter((w) => w.includes('Too many active WebGL contexts'))).toEqual([])
  })
}
