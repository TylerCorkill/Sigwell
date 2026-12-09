// T26: WCAG 2.1 AA on demo/states.html (axe), and visible focus rings / 36 px targets on every control.
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

for (const renderer of ['webgl2', 'none']) {
  test(`axe: no WCAG 2.1 AA violations (${renderer})`, async ({ page }) => {
    await page.goto(`/states.html?renderer=${renderer}`)
    await page.waitForFunction(() => document.body.dataset.ready === 'true', null, {
      timeout: 90_000,
    })
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(
      results.violations.map(
        (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`,
      ),
    ).toEqual([])
  })
}

test('buttons are at least 36 px tall and show a 2 px #1757ac focus ring', async ({ page }) => {
  await page.goto('/states.html?renderer=webgl2')
  await page.waitForFunction(() => document.body.dataset.ready === 'true', null, {
    timeout: 90_000,
  })
  const buttons = page.locator('[data-card] button:not(.pc-sr-focus):visible')
  const n = await buttons.count()
  expect(n).toBeGreaterThan(5)
  for (let i = 0; i < n; i++) {
    const b = buttons.nth(i)
    const box = (await b.boundingBox())!
    expect(box.height, await b.innerText()).toBeGreaterThanOrEqual(36)
  }
  await page.keyboard.press('Tab')
  const outline = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement
    const s = getComputedStyle(el)
    return { w: s.outlineWidth, c: s.outlineColor, o: s.outlineOffset }
  })
  expect(outline).toEqual({ w: '2px', c: 'rgb(23, 87, 172)', o: '2px' })
})
