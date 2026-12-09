import { useEffect, useMemo, useState } from 'react'
import { ClerkProvider, useAuth, useClerk } from '@clerk/clerk-react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { ApiProvider, createApi } from './api/client'
import { ApiError, setUnauthorizedHandler } from './api/http'
import { router } from './router'

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        // Avoids spending Analytics Engine reads (10K/day on Free, doc 00 §8).
        retry: (n, err) => n < 2 && !(err instanceof ApiError && err.status < 500),
        refetchOnWindowFocus: false,
      },
    },
  })
}

// Clerk's getToken, kept current without re-creating the API object.
let currentGetToken: () => Promise<string | null> = async () => null

function AuthedRouter({ queryClient }: { queryClient: QueryClient }) {
  const { isLoaded, isSignedIn, getToken } = useAuth()
  const { signOut } = useClerk()

  useEffect(() => {
    currentGetToken = getToken
  }, [getToken])
  const api = useMemo(() => createApi(() => currentGetToken()), [])

  // API 401 -> sign out and come back to this page after signing in again.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      void signOut({
        redirectUrl: '/sign-in?redirect_url=' + encodeURIComponent(location.href),
      })
    })
    return () => setUnauthorizedHandler(null)
  }, [signOut])

  const auth = useMemo(
    () => ({
      isLoaded,
      isSignedIn: !!isSignedIn,
      getToken: () => currentGetToken(),
    }),
    [isLoaded, isSignedIn],
  )

  // Re-run the guards when Clerk finishes loading or the user signs in/out.
  useEffect(() => {
    void router.invalidate()
  }, [auth])

  return (
    <ApiProvider api={api}>
      <RouterProvider router={router} context={{ auth, queryClient, api }} />
    </ApiProvider>
  )
}

export function App({ publishableKey }: { publishableKey: string }) {
  const [queryClient] = useState(createQueryClient)
  return (
    <ClerkProvider
      publishableKey={publishableKey}
      afterSignOutUrl="/sign-in"
      appearance={{
        variables: {
          colorPrimary: '#257de0',
          fontFamily: 'Inter, system-ui, sans-serif',
          borderRadius: '9px',
        },
      }}
    >
      <QueryClientProvider client={queryClient}>
        <AuthedRouter queryClient={queryClient} />
      </QueryClientProvider>
    </ClerkProvider>
  )
}
