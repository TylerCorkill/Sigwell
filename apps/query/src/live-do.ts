import { DurableObject } from 'cloudflare:workers'
import * as Sentry from '@sentry/cloudflare'
import { sentryOptions } from '@analytics/obs'

// Stub so the DO migration deploys; real logic comes in T09/T14/T19.
class LiveDOBase extends DurableObject<Env> {
  async ping() {
    return 'pong'
  }
}

// T08: Sentry wrapper. Keep the exported name `LiveDO` (the DO migration in wrangler.toml references it).
export const LiveDO = Sentry.instrumentDurableObjectWithSentry(
  (env: Env) => sentryOptions(env, 'live-do'),
  LiveDOBase,
)
export type LiveDO = LiveDOBase
