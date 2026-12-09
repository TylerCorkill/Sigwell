import { StrictMode, type ComponentType, type ReactElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import { App } from './App'
import { initSentry, SentryErrorBoundary } from './observability'
import { CrashPage } from './pages/CrashPage'

type BoundaryComponent = ComponentType<{ fallback: ReactElement; children?: ReactNode }>

export interface BootstrapDeps {
  initSentry: () => void
  SentryErrorBoundary: BoundaryComponent | typeof SentryErrorBoundary
}

const defaultDeps: BootstrapDeps = { initSentry, SentryErrorBoundary }

export function MissingClerkKey() {
  return (
    <main className="flex min-h-screen items-center justify-center p-8 text-center">
      <p className="m-0 text-base font-semibold text-bad">
        Missing VITE_CLERK_PUBLISHABLE_KEY (see apps/dashboard/README.md)
      </p>
    </main>
  )
}

/** `initSentry()` runs first (no-op without VITE_SENTRY_DSN), then everything renders inside the boundary. */
export function renderApp(rootEl: HTMLElement, deps: BootstrapDeps = defaultDeps): void {
  deps.initSentry()
  const key = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined
  const Boundary = deps.SentryErrorBoundary as BoundaryComponent
  createRoot(rootEl).render(
    <StrictMode>
      <Boundary fallback={<CrashPage />}>
        {key ? <App publishableKey={key} /> : <MissingClerkKey />}
      </Boundary>
    </StrictMode>,
  )
}
