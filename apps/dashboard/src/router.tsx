import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  stripSearchParams,
} from '@tanstack/react-router'
import type { QueryClient } from '@tanstack/react-query'
import type { SigwellApi, ProjectSummary } from './api/types'
import { queryKeys } from './api/hooks'
import { validateGlobalSearch } from './search'
import { validateInsightsSearch } from './pages/insights/search'
import { validateLiveSearch } from './pages/live/format'
import { ProjectLayout } from './shell/ProjectLayout'
import { CreateProjectPage } from './pages/CreateProjectPage'
import { HomeRedirect } from './pages/HomeRedirect'
import { InsightsPage } from './pages/InsightsPage'
import { LivePage } from './pages/LivePage'
import { NotFoundPage } from './pages/NotFoundPage'
import { OverviewPage } from './pages/OverviewPage'
import { SettingsPage } from './pages/SettingsPage'
import { SignInPage } from './pages/SignInPage'
import { FullPageSpinner } from './ui/Spinner'

export interface RouterAuth {
  isLoaded: boolean
  isSignedIn: boolean
  getToken: () => Promise<string | null>
}
export interface RouterContext {
  auth: RouterAuth
  queryClient: QueryClient
  api: SigwellApi
}

export const LAST_PROJECT_KEY = 'pulse.lastProject'

const rootRoute = createRootRouteWithContext<RouterContext>()({
  beforeLoad: ({ context, location }) => {
    // While Clerk is loading, do not redirect: the root component shows a spinner.
    if (!context.auth.isLoaded) return
    if (!context.auth.isSignedIn && !location.pathname.startsWith('/sign-in')) {
      throw redirect({ href: `/sign-in?redirect_url=${encodeURIComponent(location.href)}` })
    }
  },
  component: RootComponent,
  notFoundComponent: NotFoundPage,
})

function RootComponent() {
  const { auth } = rootRoute.useRouteContext()
  if (!auth.isLoaded) return <FullPageSpinner />
  return <Outlet />
}

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sign-in/$',
  component: SignInPage,
})

const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: HomeRedirect,
})

const newProjectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/new',
  component: CreateProjectPage,
})

const projectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/p/$projectId',
  validateSearch: validateGlobalSearch,
  beforeLoad: async ({
    params,
    context,
  }): Promise<{ project: ProjectSummary | null; projectError: Error | null }> => {
    if (!context.auth.isLoaded || !context.auth.isSignedIn) {
      return { project: null, projectError: null }
    }
    try {
      const project = await context.queryClient.fetchQuery({
        queryKey: queryKeys.project(params.projectId),
        queryFn: () => context.api.getProject(params.projectId),
        staleTime: 30_000,
      })
      try {
        localStorage.setItem(LAST_PROJECT_KEY, params.projectId)
      } catch {
        // private mode: not remembering the last project is fine
      }
      return { project, projectError: null }
    } catch (e) {
      // Rendered inside the shell (sidebar stays): NoAccessPage / ErrorPage.
      return { project: null, projectError: e instanceof Error ? e : new Error(String(e)) }
    }
  },
  component: ProjectLayout,
})

const projectIndexRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: '/',
  beforeLoad: ({ params, search }) => {
    throw redirect({
      to: '/p/$projectId/overview',
      params: { projectId: params.projectId },
      search: { range: search.range },
      replace: true,
    })
  },
})

// Page tickets replace the component only; they add their own validateSearch here if needed (§4).
const overviewRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: 'overview',
  component: OverviewPage,
})
const liveRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: 'live',
  validateSearch: validateLiveSearch,
  search: { middlewares: [stripSearchParams({ hide: [] as string[] })] }, // no `hide=[]` noise in URLs
  component: LivePage,
})
const insightsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: 'insights',
  validateSearch: validateInsightsSearch,
  component: InsightsPage,
})
const settingsRoute = createRoute({
  getParentRoute: () => projectRoute,
  path: 'settings',
  component: SettingsPage,
})

const routeTree = rootRoute.addChildren([
  signInRoute,
  homeRoute,
  newProjectRoute,
  projectRoute.addChildren([
    projectIndexRoute,
    overviewRoute,
    liveRoute,
    insightsRoute,
    settingsRoute,
  ]),
])

export const router = createRouter({
  routeTree,
  context: undefined as unknown as RouterContext, // supplied by <RouterProvider context={...}>
  defaultPreload: 'intent',
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
