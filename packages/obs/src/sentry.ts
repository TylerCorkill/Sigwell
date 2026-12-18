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
    // LiveDO's real traffic is RPC (ingest, readRollupDay). @sentry/cloudflare only wraps a
    // Durable Object's RPC methods, and so only reports their errors as `live-do`, when this is
    // set; without it they surface only in the caller (T08 step 3, 2026-12-17). The empty binding
    // list keeps LiveDO from appending trace arguments to its own outgoing calls.
    ...(service === 'live-do'
      ? // enableRpcTracePropagation is deprecated for callers; receivers still use it (SDK docs).
        { enableRpcTracePropagation: true, rpcTracePropagationBindings: [] }
      : {}),
  }
}
