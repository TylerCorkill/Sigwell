/**
 * Guard for the Sentry debug endpoints (`GET /__debug/sentry`, `GET /api/__debug/sentry`).
 * True only when ENVIRONMENT is not production, SENTRY_DEBUG_TOKEN is set and non-empty,
 * and the `x-pulse-debug` request header equals it. Callers answer 404 otherwise.
 */
export function sentryDebugAllowed(
  request: Request,
  env: { ENVIRONMENT: string; SENTRY_DEBUG_TOKEN?: string },
): boolean {
  if (env.ENVIRONMENT === 'production') return false
  const token = env.SENTRY_DEBUG_TOKEN
  if (!token) return false
  return request.headers.get('x-pulse-debug') === token
}
