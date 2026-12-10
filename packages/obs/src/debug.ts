/**
 * Guard for the Sentry debug endpoints (`GET /__debug/sentry`, `GET /api/__debug/sentry`).
 * True only when ENVIRONMENT is not production, SENTRY_DEBUG_TOKEN is set and non-empty,
 * and the `x-pulse-debug` request header equals it. Callers answer 404 otherwise.
 */
export function sentryDebugAllowed(
  // Only the headers are read; a structural type accepts both the Workers and the Node Request.
  request: { headers: { get(name: string): string | null } },
  env: { ENVIRONMENT: string; SENTRY_DEBUG_TOKEN?: string },
): boolean {
  if (env.ENVIRONMENT === 'production') return false
  const token = env.SENTRY_DEBUG_TOKEN
  if (!token) return false
  return request.headers.get('x-pulse-debug') === token
}
