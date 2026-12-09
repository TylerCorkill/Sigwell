import type { Locator, Page } from '@playwright/test'

export type Rgb = [number, number, number]

export const CLEAR: Rgb = [250, 250, 248] // #fafaf8
export const BLUE: Rgb = [37, 125, 224] // #257de0

export async function hasWebGpuAdapter(page: Page): Promise<boolean> {
  await page.goto('/?renderer=none')
  return page.evaluate(async () => {
    try {
      const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu
      return !!gpu && !!(await gpu.requestAdapter())
    } catch {
      return false
    }
  })
}

/** Screenshot the element and read pixels (CSS px == image px at deviceScaleFactor 1). */
export async function pixels(
  page: Page,
  el: Locator,
  points: Array<[number, number]>,
): Promise<Rgb[]> {
  const png = (await el.screenshot()).toString('base64')
  return page.evaluate(
    async ({ png, points }) => {
      const img = new Image()
      img.src = 'data:image/png;base64,' + png
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.width
      c.height = img.height
      const g = c.getContext('2d')!
      g.drawImage(img, 0, 0)
      return points.map(([x, y]) => Array.from(g.getImageData(x, y, 1, 1).data.slice(0, 3)) as Rgb)
    },
    { png, points },
  )
}

export function near(a: Rgb, b: Rgb, tol = 3): boolean {
  return a.every((v, i) => Math.abs(v - b[i]!) <= tol)
}

/** Waits until the first chart reports `ready` and returns its backend. */
export async function waitReady(page: Page): Promise<string> {
  await page.waitForFunction(
    () => document.querySelector('#backend-label')?.getAttribute('data-status') === 'ready',
  )
  return (await page.locator('#backend-label').getAttribute('data-backend')) ?? ''
}

/**
 * The test pattern on the 480x260 demo chart: plot = x 48..472, y 8..236, rect = middle 50%:
 * x 154..366, y 65..179.
 */
export async function expectTestPattern(page: Page): Promise<void> {
  const chart = page.locator('#chart-wrap')
  const [inside, left, right, above, below, corner] = await pixels(page, chart, [
    [260, 120],
    [150, 120],
    [370, 120],
    [260, 60],
    [260, 184],
    [10, 10],
  ])
  const { expect } = await import('@playwright/test')
  expect(near(inside!, BLUE), `inside rect ${inside}`).toBe(true)
  for (const [name, px] of Object.entries({ left, right, above, below, corner })) {
    expect(near(px!, CLEAR), `${name} ${px}`).toBe(true)
  }
}
