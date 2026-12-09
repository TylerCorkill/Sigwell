import { createClerkClient } from '@clerk/backend'
import type { AuthContext, SessionEnv } from './types'

type Client = ReturnType<typeof createClerkClient>
let cached: { key: string; client: Client } | undefined

function clientFor(env: SessionEnv): Client {
  const key = `${env.CLERK_SECRET_KEY}\n${env.CLERK_PUBLISHABLE_KEY}`
  if (cached?.key !== key) {
    cached = {
      key,
      client: createClerkClient({
        secretKey: env.CLERK_SECRET_KEY,
        publishableKey: env.CLERK_PUBLISHABLE_KEY,
      }),
    }
  }
  return cached.client
}

/** `.dev.vars` and `wrangler secret put` often carry the PEM with literal `\n` sequences. */
function normalizePem(pem: string): string {
  return pem.includes('\\n') ? pem.replace(/\\n/g, '\n') : pem
}

/**
 * Verifies the Clerk session JWT (`__session` cookie or `Authorization: Bearer`) with the
 * networkless `jwtKey`. Returns null for every failure (missing, expired, wrong key, wrong
 * `azp`, `pat_` tokens in v0); the caller answers 401. Never logs the token.
 */
export async function authenticate(request: Request, env: SessionEnv): Promise<AuthContext | null> {
  const authz = request.headers.get('Authorization')
  if (authz !== null && /^Bearer\s+pat_/i.test(authz)) return null // personal access tokens: T43

  let state
  try {
    state = await clientFor(env).authenticateRequest(request, {
      jwtKey: normalizePem(env.CLERK_JWT_KEY),
      authorizedParties: [env.APP_ORIGIN],
    })
  } catch (err) {
    console.debug(JSON.stringify({ msg: 'auth_error', error: String(err) }))
    return null
  }
  if (!state.isSignedIn) {
    console.debug(
      JSON.stringify({ msg: 'auth_rejected', status: state.status, reason: state.reason }),
    )
    return null
  }
  const { userId, sessionId } = state.toAuth()
  if (!userId || !sessionId) return null
  return { kind: 'session', userId, sessionId }
}
