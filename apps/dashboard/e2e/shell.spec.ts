import { clerk, setupClerkTestingToken } from '@clerk/testing/playwright'
import { expect, test, type Page } from '@playwright/test'
import { stubApi } from './fixtures'

// Needs a Clerk DEVELOPMENT instance: see apps/dashboard/README.md ("E2E tests").
const SIGN_IN = {
  strategy: 'email_code' as const,
  identifier: 'e2e+clerk_test@example.com',
}

async function signIn(page: Page) {
  await setupClerkTestingToken({ page })
  await page.goto('/sign-in')
  await clerk.loaded({ page })
  await clerk.signIn({ page, signInParams: SIGN_IN })
}

test('signed out: redirects to /sign-in with redirect_url and loads no charts WASM', async ({
  page,
}) => {
  const requests: string[] = []
  page.on('request', (r) => requests.push(r.url()))
  await setupClerkTestingToken({ page })
  await page.goto('/p/anything/insights')
  await expect(page).toHaveURL(/\/sign-in\?redirect_url=%2Fp%2Fanything%2Finsights/)
  expect(requests.filter((u) => u.endsWith('.wasm'))).toEqual([])
})

test('project switcher lists projects and keeps page and range', async ({ page }) => {
  await stubApi(page)
  await signIn(page)
  await page.goto('/p/prj_a/insights?range=7d')
  await expect(page.getByRole('heading', { name: 'Insights' })).toBeVisible()
  await page.getByRole('button', { name: 'Switch project' }).click()
  await expect(page.getByRole('menuitem')).toHaveText(['Acme✓', 'Beta', 'New project'])
  await page.getByRole('menuitem', { name: 'Beta' }).click()
  await expect(page).toHaveURL(/\/p\/prj_b\/insights\?range=7d/)
})

test('no-access page for a project the user is not a member of', async ({ page }) => {
  await stubApi(page)
  await signIn(page)
  await page.goto('/p/prj_x/overview')
  await expect(
    page.getByText("You don't have access to this project, or it doesn't exist."),
  ).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
})

test('range persists across sidebar navigation; bogus range falls back to 30d', async ({
  page,
}) => {
  await stubApi(page)
  await signIn(page)
  await page.goto('/p/prj_a/overview?range=7d')
  await page.getByRole('link', { name: 'Insights' }).click()
  await expect(page).toHaveURL(/range=7d/)
  await page.getByRole('link', { name: 'Live events' }).click()
  await expect(page).toHaveURL(/range=7d/)
  await page.goto('/p/prj_a/overview?range=bogus')
  await expect(page).toHaveURL(/range=30d/)
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible()
})
