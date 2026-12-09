import * as Sentry from '@sentry/react'
import { scrubBrowserEvent } from '@analytics/obs/scrub'

// Vite env (T27 adds vite/client types and the vite config); typed locally so this file typechecks now.
const viteEnv = (import.meta as unknown as { env: Record<string, string | undefined> }).env

/** No-op when VITE_SENTRY_DSN is empty. T27 calls this first thing in src/main.tsx. */
export function initSentry(): void {
  Sentry.init({
    dsn: viteEnv.VITE_SENTRY_DSN || undefined,
    environment: viteEnv.MODE,
    release: viteEnv.VITE_SENTRY_RELEASE,
    sendDefaultPii: false,
    tracesSampleRate: 0,
    beforeSend: scrubBrowserEvent,
  })
}

/** `setPanicReporter` is T23's export from @analytics/charts (passed in so this file does not import it). */
export function reportChartsPanics(
  setPanicReporter: (cb: (e: { message: string; location?: string }) => void) => void,
): void {
  setPanicReporter((e) => {
    Sentry.captureException(new Error('charts panic: ' + e.message), {
      extra: e,
      tags: { service: 'charts' },
    })
  })
}

export const SentryErrorBoundary = Sentry.ErrorBoundary
