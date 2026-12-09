import type { Page } from '@playwright/test'

export const PROJECTS = [
  { id: 'prj_a', name: 'Acme', role: 'owner', createdAt: '2026-12-01T00:00:00Z' },
  { id: 'prj_b', name: 'Beta', role: 'viewer', createdAt: '2026-12-02T00:00:00Z' },
]

const json = (status: number, body: unknown) => ({
  status,
  contentType: 'application/json',
  headers: { 'x-request-id': 'req_e2e' },
  body: JSON.stringify(body),
})

/** Stubs every /api/** request with the PulseApi shapes (no Query Worker needed). */
export async function stubApi(page: Page, opts: { projects?: typeof PROJECTS } = {}) {
  const projects = opts.projects ?? PROJECTS
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path === '/api/projects') {
      return route.fulfill(json(200, { ok: true, projects }))
    }
    const m = /^\/api\/projects\/([^/]+)$/.exec(path)
    if (m) {
      const p = projects.find((x) => x.id === m[1])
      if (p) return route.fulfill(json(200, { ok: true, project: p }))
      return route.fulfill(
        json(403, {
          ok: false,
          error: { code: 'forbidden', message: 'not a member of this project', retryable: false },
        }),
      )
    }
    return route.fulfill(
      json(404, { ok: false, error: { code: 'not_found', message: 'no route' } }),
    )
  })
}
