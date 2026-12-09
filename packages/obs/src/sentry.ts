import type { CloudflareOptions } from '@sentry/cloudflare'
import { scrubEvent } from './scrub'
import type { Service } from './logger'

export function sentryOptions(
  env: { SENTRY_DSN?: string; ENVIRONMENT: string; SENTRY_RELEASE?: string },
  service: Service,
): CloudflareOptions {
  const dsn = env.SENTRY_DSN && env.SENTRY_DSN !== 'unset' ? env.SENTRY_DSN : undefined
  return {
    dsn,
    environment: env.ENVIRONMENT,
    release: env.SENTRY_RELEASE,
    sendDefaultPii: false,
    tracesSampleRate: 0,
    beforeSend: scrubEvent,
    beforeSendTransaction: () => null,
    initialScope: { tags: { service } },
  }
}
