import { act, render } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { vi } from 'vitest'
import { createQueryClient } from '../../App'
import { ApiProvider, createApi } from '../../api/client'
import type { Member, ProjectSummary, WriteKey } from '../../api/types'
import { router, type RouterAuth } from '../../router'

import { setClerkUser } from './clerk-mock'

export const ME = 'user_me'

export const member = (over: Partial<Member> & { userId: string }): Member => ({
  email: null,
  name: null,
  image: null,
  role: 'viewer',
  addedAt: '2026-12-01T00:00:00.000Z',
  ...over,
})

export const wkey = (over: Partial<WriteKey> & { id: string }): WriteKey => ({
  name: 'Website',
  environment: 'production',
  key: `wk_live_${over.id}`,
  createdAt: '2026-12-01T00:00:00.000Z',
  revokedAt: null,
  ...over,
})

export const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers })

export const apiError = (status: number, code: string, message: string, requestId?: string) =>
  json(
    status,
    { ok: false, error: { code, message, retryable: false } },
    requestId ? { 'x-request-id': requestId } : {},
  )

export interface FakeServer {
  role: 'owner' | 'viewer'
  projects: ProjectSummary[]
  members: Member[]
  keys: WriteKey[]
  /** Per "METHOD /path" override; return undefined to fall through to the default handler. */
  overrides: Record<string, (init: RequestInit) => Response | Promise<Response> | undefined>
  fetch: ReturnType<typeof vi.fn>
  /** Parsed JSON bodies of the mutating calls, "METHOD /path" -> body. */
  calls: string[]
}

export function fakeServer(
  init: { role?: 'owner' | 'viewer'; members?: Member[]; keys?: WriteKey[] } = {},
): FakeServer {
  const s: FakeServer = {
    role: init.role ?? 'owner',
    projects: [],
    members: init.members ?? [
      member({ userId: ME, name: 'Ada Lovelace', email: 'ada@example.com', role: 'owner' }),
    ],
    keys: init.keys ?? [wkey({ id: 'one' })],
    overrides: {},
    calls: [],
    fetch: vi.fn(),
  }
  s.projects = [
    { id: 'prj_a', name: 'Acme', role: s.role, createdAt: '2026-12-01T00:00:00Z' },
    { id: 'prj_b', name: 'Beta', role: 'owner', createdAt: '2026-12-02T00:00:00Z' },
  ]
  s.fetch.mockImplementation(async (path: string, reqInit: RequestInit = {}) => {
    const method = reqInit.method ?? 'GET'
    const key = `${method} ${path}`
    s.calls.push(`${key}${reqInit.body ? ' ' + String(reqInit.body) : ''}`)
    const override = s.overrides[key]
    if (override) {
      const r = await override(reqInit)
      if (r) return r
    }
    if (key === 'GET /api/projects') return json(200, { ok: true, projects: s.projects })
    const pm = /^GET \/api\/projects\/(prj_[ab])$/.exec(key)
    if (pm) {
      const project = s.projects.find((p) => p.id === pm[1])
      return project ? json(200, { ok: true, project }) : apiError(403, 'forbidden', 'not a member')
    }
    if (key === 'GET /api/projects/prj_a/members')
      return json(200, { ok: true, members: s.members })
    if (key === 'GET /api/projects/prj_a/keys') return json(200, { ok: true, keys: s.keys })
    if (key === 'POST /api/projects/prj_a/members') {
      const { email } = JSON.parse(String(reqInit.body)) as { email: string }
      const m = member({ userId: 'user_new', email, name: null })
      s.members = [...s.members, m]
      return json(201, { ok: true, member: m })
    }
    let m = /^DELETE \/api\/projects\/prj_a\/members\/(.+)$/.exec(key)
    if (m) {
      s.members = s.members.filter((x) => x.userId !== m![1])
      if (m[1] === ME) s.projects = s.projects.filter((p) => p.id !== 'prj_a')
      return new Response(null, { status: 204 })
    }
    if (key === 'POST /api/projects/prj_a/keys') {
      const b = JSON.parse(String(reqInit.body)) as {
        name: string
        environment: WriteKey['environment']
      }
      const k = wkey({
        id: 'created',
        name: b.name,
        environment: b.environment,
        key: `${b.environment === 'production' ? 'wk_live_' : 'wk_test_'}created`,
        createdAt: '2026-12-08T00:00:00.000Z',
      })
      s.keys = [k, ...s.keys]
      return json(201, { ok: true, key: k })
    }
    m = /^DELETE \/api\/projects\/prj_a\/keys\/(.+)$/.exec(key)
    if (m) {
      const k = s.keys.find((x) => x.id === m![1])!
      const revoked = { ...k, revokedAt: '2026-12-08T00:00:00.000Z' }
      s.keys = s.keys.map((x) => (x.id === k.id ? revoked : x))
      return json(200, { ok: true, key: revoked })
    }
    return apiError(404, 'not_found', 'no route')
  })
  return s
}

const auth: RouterAuth = { isLoaded: true, isSignedIn: true, getToken: async () => 't' }

export async function mountSettings(server: FakeServer, opts: { userId?: string } = {}) {
  setClerkUser(opts.userId ?? ME)
  vi.stubGlobal('fetch', server.fetch)
  const api = createApi(async () => 't')
  const queryClient = createQueryClient()
  queryClient.setDefaultOptions({ queries: { retry: false } })
  render(
    <QueryClientProvider client={queryClient}>
      <ApiProvider api={api}>
        <RouterProvider router={router} context={{ auth, queryClient, api }} />
      </ApiProvider>
    </QueryClientProvider>,
  )
  await act(async () => {
    await router.navigate({ href: '/p/prj_a/settings', replace: true })
  })
}
