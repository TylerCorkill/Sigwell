import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createQueryClient } from '../App'
import { ApiProvider } from '../api/client'
import { ApiError } from '../api/http'
import type { ProjectSummary, PulseApi } from '../api/types'
import { router, type RouterAuth } from '../router'

// Clerk is mocked: tests never reach the Clerk network.
vi.mock('@clerk/clerk-react', () => ({
  SignIn: () => <div>clerk-sign-in</div>,
  UserButton: () => <button aria-label="Account">U</button>,
  useAuth: () => ({ userId: 'user_x' }),
  useUser: () => ({
    user: { fullName: 'Ada Lovelace', externalAccounts: [{ provider: 'oauth_github' }] },
  }),
}))

const projects: ProjectSummary[] = [
  { id: 'prj_a', name: 'Acme', role: 'owner', createdAt: '2026-12-01T00:00:00Z' },
  { id: 'prj_b', name: 'Beta', role: 'viewer', createdAt: '2026-12-02T00:00:00Z' },
]

const api: PulseApi = {
  listProjects: async () => projects,
  createProject: async (name) => ({ ...projects[0]!, name }),
  getProject: async (id) => {
    const p = projects.find((x) => x.id === id)
    if (p) return p
    if (id === 'prj_500') {
      throw new ApiError({ status: 500, code: 'internal', message: 'boom', requestId: 'req_42' })
    }
    throw new ApiError({ status: 403, code: 'forbidden', message: 'not a member' })
  },
  query: async () => {
    throw new Error('unused')
  },
  eventNames: async () => [],
  listMembers: async () => [],
  addMember: async () => {
    throw new Error('unused')
  },
  removeMember: async () => {},
  listKeys: async () => [],
  createKey: async () => {
    throw new Error('unused')
  },
  revokeKey: async () => {
    throw new Error('unused')
  },
}

const signedIn: RouterAuth = { isLoaded: true, isSignedIn: true, getToken: async () => 't' }
const signedOut: RouterAuth = { isLoaded: true, isSignedIn: false, getToken: async () => null }

async function mount(auth: RouterAuth, href: string) {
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
    await router.navigate({ href, replace: true })
  })
}

beforeEach(() => {
  localStorage.clear()
})

describe('shell', () => {
  it('redirects signed-out users to /sign-in with redirect_url', async () => {
    await mount(signedOut, '/p/anything/insights?range=7d')
    await screen.findByText('clerk-sign-in')
    expect(router.state.location.pathname).toBe('/sign-in')
    expect(router.state.location.search).toMatchObject({
      redirect_url: '/p/anything/insights?range=7d',
    })
  })

  it('renders the v0 sidebar only, keeps range across nav, remembers the project', async () => {
    const user = userEvent.setup()
    await mount(signedIn, '/p/prj_a/insights?range=7d')
    await screen.findByRole('heading', { name: 'Insights' })
    const nav = screen.getByRole('navigation', { name: 'Main' })
    for (const label of ['Overview', 'Live events', 'Insights', 'Members & keys']) {
      expect(nav.textContent).toContain(label)
    }
    for (const label of ['Funnels', 'Retention', 'SQL', 'Pipeline']) {
      expect(nav.textContent).not.toContain(label)
    }
    expect(screen.getByRole('link', { name: 'Insights' }).getAttribute('aria-current')).toBe('page')
    expect(await screen.findByText('Ada Lovelace')).toBeTruthy()
    await waitFor(() => expect(screen.getByText('Owner · GitHub sign-in')).toBeTruthy())
    expect(localStorage.getItem('pulse.lastProject')).toBe('prj_a')

    await user.click(screen.getByRole('link', { name: 'Overview' }))
    await screen.findByRole('heading', { name: 'Overview' })
    expect(router.state.location.search).toMatchObject({ range: '7d' })
    await user.click(screen.getByRole('link', { name: 'Members & keys' }))
    await screen.findByRole('heading', { name: 'Members & keys' })
    expect(router.state.location.search).toMatchObject({ range: '7d' })
  })

  it('falls back to 30d for a bogus range', async () => {
    await mount(signedIn, '/p/prj_a/overview?range=bogus')
    await screen.findByRole('heading', { name: 'Overview' })
    expect(router.state.location.search).toMatchObject({ range: '30d' })
  })

  it('project switcher lists projects and keeps page and range', async () => {
    const user = userEvent.setup()
    await mount(signedIn, '/p/prj_a/insights?range=90d')
    await screen.findByRole('heading', { name: 'Insights' })
    await user.click(await screen.findByRole('button', { name: 'Switch project' }))
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((i) => i.textContent)).toEqual(['Acme✓', 'Beta', 'New project'])
    await user.click(screen.getByRole('menuitem', { name: 'Beta' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/p/prj_b/insights'))
    expect(router.state.location.search).toMatchObject({ range: '90d' })
  })

  it('shows the no-access page inside the shell for 403/404', async () => {
    await mount(signedIn, '/p/prj_x/overview')
    await screen.findByText("You don't have access to this project, or it doesn't exist.")
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Go to my projects' })).toBeTruthy()
  })

  it('shows the error page with request id and a working Retry for 5xx', async () => {
    await mount(signedIn, '/p/prj_500/overview')
    await screen.findByRole('heading', { name: "Couldn't load this page" })
    expect(screen.getByText('boom')).toBeTruthy()
    expect(screen.getByText('req_42')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  })

  it('/ goes to /projects/new with no projects, and creating one lands on its settings', async () => {
    const user = userEvent.setup()
    const list = vi.spyOn(api, 'listProjects').mockResolvedValue([])
    const create = vi
      .spyOn(api, 'createProject')
      .mockResolvedValue({ ...projects[0]!, id: 'prj_new', name: 'Acme' })
    const get = vi.spyOn(api, 'getProject').mockResolvedValue({ ...projects[0]!, id: 'prj_new' })
    await mount(signedIn, '/')
    await screen.findByRole('button', { name: 'Create project' })
    expect(router.state.location.pathname).toBe('/projects/new')
    await user.type(screen.getByRole('textbox', { name: 'Project name' }), '  Acme  ')
    await user.click(screen.getByRole('button', { name: 'Create project' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/p/prj_new/settings'))
    expect(create).toHaveBeenCalledWith('Acme')
    list.mockRestore()
    create.mockRestore()
    get.mockRestore()
  })

  it('/ goes to the last used project, else the first', async () => {
    localStorage.setItem('pulse.lastProject', 'prj_b')
    await mount(signedIn, '/')
    await waitFor(() => expect(router.state.location.pathname).toBe('/p/prj_b/overview'))
    cleanup()
    localStorage.setItem('pulse.lastProject', 'prj_gone')
    await mount(signedIn, '/projects/new')
    await act(async () => {
      await router.navigate({ href: '/', replace: true })
    })
    await waitFor(() => expect(router.state.location.pathname).toBe('/p/prj_a/overview'))
  })
})
