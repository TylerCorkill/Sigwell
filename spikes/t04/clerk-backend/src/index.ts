import { createClerkClient } from '@clerk/backend'

interface Env {
  CLERK_JWT_KEY: string
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const t0 = performance.now()
    const clerk = createClerkClient({
      secretKey: 'sk_test_dummy',
      publishableKey: 'pk_live_Y2xlcmsuZXhhbXBsZS5jb20k',
    })
    const state = await clerk.authenticateRequest(request, {
      jwtKey: env.CLERK_JWT_KEY,
      authorizedParties: ['http://localhost:8787'],
    })
    const auth = state.toAuth()
    return Response.json({
      status: state.status,
      isSignedIn: state.isSignedIn,
      reason: state.reason ?? null,
      userId: auth && 'userId' in auth ? auth.userId : null,
      wallMs: performance.now() - t0,
    })
  },
}
