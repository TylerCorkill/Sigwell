import AxeBuilder from '@axe-core/playwright'
import { clerk, setupClerkTestingToken } from '@clerk/testing/playwright'
import { expect, test, type Page } from '@playwright/test'

// Needs a Clerk DEVELOPMENT instance: see apps/dashboard/README.md ("E2E tests").
// The Clerk user id of the e2e user is unknown here, so "(you)" is not asserted; `me` is only
// used to build the fixtures.
const SIGN_IN = { strategy: 'email_code' as const, identifier: 'e2e+clerk_test@example.com' }

async function signIn(page: Page) {
  await setupClerkTestingToken({ page })
  await page.goto('/sign-in')
  await clerk.loaded({ page })
  await clerk.signIn({ page, signInParams: SIGN_IN })
}

interface Member {
  userId: string
  email: string | null
  name: string | null
  image: string | null
  role: 'owner' | 'admin' | 'viewer'
  addedAt: string
}
interface Key {
  id: string
  name: string
  environment: 'production' | 'staging' | 'development'
  key: string
  createdAt: string
  revokedAt: string | null
}

const json = (status: number, body: unknown) => ({
  status,
  contentType: 'application/json',
  headers: { 'x-request-id': 'req_e2e' },
  body: JSON.stringify(body),
})
const err = (status: number, code: string, message: string) =>
  json(status, { ok: false, error: { code, message, retryable: false } })

/** Stubs /api/** for one project; mutations change the in-memory state like T21 would. */
async function stubProject(
  page: Page,
  opts: { role: 'owner' | 'viewer'; failMemberAdd?: [number, string, string] },
) {
  const state = {
    members: [
      {
        userId: 'user_owner',
        email: 'owner@example.com',
        name: 'Olive Owner',
        image: null,
        role: 'owner',
        addedAt: '2026-12-01T00:00:00.000Z',
      },
      {
        userId: 'user_v',
        email: 'viewer@example.com',
        name: null,
        image: null,
        role: 'viewer',
        addedAt: '2026-12-02T00:00:00.000Z',
      },
    ] as Member[],
    keys: [
      {
        id: 'key_1',
        name: 'Website',
        environment: 'production',
        key: 'wk_live_e2e1',
        createdAt: '2026-12-01T00:00:00.000Z',
        revokedAt: null,
      },
    ] as Key[],
  }
  await page.route('**/api/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    const method = req.method()
    const project = {
      id: 'prj_a',
      name: 'Acme',
      role: opts.role,
      createdAt: '2026-12-01T00:00:00Z',
    }
    if (path === '/api/projects') return route.fulfill(json(200, { ok: true, projects: [project] }))
    if (path === '/api/projects/prj_a') return route.fulfill(json(200, { ok: true, project }))
    if (path === '/api/projects/prj_a/members' && method === 'GET') {
      return route.fulfill(json(200, { ok: true, members: state.members }))
    }
    if (path === '/api/projects/prj_a/members' && method === 'POST') {
      if (opts.failMemberAdd) return route.fulfill(err(...opts.failMemberAdd))
      const { email } = req.postDataJSON() as { email: string }
      const m: Member = {
        userId: 'user_new',
        email,
        name: null,
        image: null,
        role: 'viewer',
        addedAt: '2026-12-08T00:00:00.000Z',
      }
      state.members.push(m)
      return route.fulfill(json(201, { ok: true, member: m }))
    }
    const dm = /^\/api\/projects\/prj_a\/members\/(.+)$/.exec(path)
    if (dm && method === 'DELETE') {
      state.members = state.members.filter((m) => m.userId !== dm[1])
      return route.fulfill({ status: 204, headers: { 'x-request-id': 'req_e2e' } })
    }
    if (path === '/api/projects/prj_a/keys' && method === 'GET') {
      return route.fulfill(json(200, { ok: true, keys: state.keys }))
    }
    if (path === '/api/projects/prj_a/keys' && method === 'POST') {
      const b = req.postDataJSON() as { name: string; environment: Key['environment'] }
      const k: Key = {
        id: 'key_new',
        name: b.name,
        environment: b.environment,
        key: `${b.environment === 'production' ? 'wk_live_' : 'wk_test_'}e2enew`,
        createdAt: '2026-12-08T00:00:00.000Z',
        revokedAt: null,
      }
      state.keys.unshift(k)
      return route.fulfill(json(201, { ok: true, key: k }))
    }
    const km = /^\/api\/projects\/prj_a\/keys\/(.+)$/.exec(path)
    if (km && method === 'DELETE') {
      const k = state.keys.find((x) => x.id === km[1])!
      k.revokedAt = '2026-12-08T00:00:00.000Z'
      return route.fulfill(json(200, { ok: true, key: k }))
    }
    return route.fulfill(err(404, 'not_found', 'no route'))
  })
}

async function noSeriousViolations(page: Page) {
  const results = await new AxeBuilder({ page }).analyze()
  const bad = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
  expect(bad.map((v) => `${v.id}: ${v.help}`)).toEqual([])
}

test.describe('owner', () => {
  test.beforeEach(async ({ context, page }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await stubProject(page, { role: 'owner' })
    await signIn(page)
    await page.goto('/p/prj_a/settings')
    await expect(page.getByRole('heading', { name: 'Members & keys' })).toBeVisible()
  })

  test('add and remove a member', async ({ page }) => {
    await page.getByLabel('Add a member by email').fill('new@example.com')
    await page.getByRole('button', { name: 'Add as viewer' }).click()
    await expect(page.getByText('Added new@example.com as a viewer.')).toBeVisible()
    await expect(page.getByRole('list').getByText('new@example.com')).toBeVisible()

    await page.getByRole('button', { name: 'Remove new@example.com' }).click()
    const dialog = page.getByRole('alertdialog')
    await expect(dialog).toContainText('Remove new@example.com?')
    await noSeriousViolations(page)
    await dialog.getByRole('button', { name: 'Remove' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('list').getByText('new@example.com')).toBeHidden()
  })

  test('create then revoke a key', async ({ page }) => {
    await page.getByRole('button', { name: 'New write key' }).click()
    await page.getByLabel('Name').fill('iOS app')
    // React Aria hides the native input under a styled dot: click the label, as a user would.
    await page.getByRole('radiogroup', { name: 'Environment' }).getByText('Staging').click()
    await expect(page.getByRole('radio', { name: 'Staging' })).toBeChecked()
    await page.getByRole('button', { name: 'Create key' }).click()
    await expect(page.getByText('wk_test_e2enew')).toBeVisible()

    await page.getByRole('button', { name: 'Revoke iOS app' }).click()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke key' }).click()
    await expect(page.getByText('Revoked keys (1)')).toBeVisible()
  })

  test('copy buttons and snippet tabs', async ({ page }) => {
    await page.getByRole('button', { name: 'Copy key Website' }).click()
    await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('wk_live_e2e1')

    await expect(page.locator('pre')).toContainText('npm install @analytics/sdk-web')
    await page.getByRole('tab', { name: 'Script tag' }).click()
    await expect(page.locator('pre')).toContainText('/sdk/analytics-web-')
    await page.getByRole('button', { name: 'Copy snippet' }).click()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
      "writeKey: 'wk_live_e2e1'",
    )
    await noSeriousViolations(page)
  })
})

test('add member error: user_not_found shows the server message', async ({ page }) => {
  await stubProject(page, {
    role: 'owner',
    failMemberAdd: [
      404,
      'user_not_found',
      'no Sigwell user with that email; ask them to sign in once, then add them',
    ],
  })
  await signIn(page)
  await page.goto('/p/prj_a/settings')
  await page.getByLabel('Add a member by email').fill('ghost@example.com')
  await page.getByRole('button', { name: 'Add as viewer' }).click()
  await expect(page.getByText(/no Sigwell user with that email/)).toBeVisible()
})

test('viewer: read-only, copy still works', async ({ context, page }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await stubProject(page, { role: 'viewer' })
  await signIn(page)
  await page.goto('/p/prj_a/settings')
  await expect(page.getByText("You're a viewer.")).toBeVisible()
  await expect(page.getByLabel('Add a member by email')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Remove/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Revoke/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'New write key' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Copy key Website' }).click()
  await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible()
  await noSeriousViolations(page)
})
