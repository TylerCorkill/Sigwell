export function json(body: unknown, init?: ResponseInit): Response {
  const headers = new Headers(init?.headers)
  headers.set('Content-Type', 'application/json; charset=utf-8')
  return new Response(JSON.stringify(body), { ...init, status: init?.status ?? 200, headers })
}

export interface ErrorSpec {
  status: number
  /** Open set: malformed_body, batch_too_large, unauthorized, forbidden, origin_not_allowed, rate_limited, ... */
  code: string
  message: string
  /** Default: true for 429 and 5xx, false otherwise. */
  retryable?: boolean
  /** Integer >= 0; also sets the Retry-After header. */
  retryAfterSec?: number
  /** Only for 413 batch_too_large. */
  split?: boolean
  headers?: HeadersInit
}

export function jsonError(e: ErrorSpec): Response {
  const error: Record<string, unknown> = {
    code: e.code,
    message: e.message,
    retryable: e.retryable ?? (e.status === 429 || e.status >= 500),
  }
  if (e.retryAfterSec !== undefined) error.retryAfterSec = e.retryAfterSec
  if (e.split !== undefined) error.split = e.split
  const headers = new Headers(e.headers)
  if (e.retryAfterSec !== undefined) headers.set('Retry-After', String(e.retryAfterSec))
  return json({ ok: false, error }, { status: e.status, headers })
}

export class HttpError extends Error {
  constructor(public spec: ErrorSpec) {
    super(spec.message)
    this.name = 'HttpError'
  }
}

/** Copy of `res` with `headers` set (responses from fetch() may be immutable). */
export function withHeaders(res: Response, headers: Record<string, string>): Response {
  const copy = new Response(res.body, res)
  for (const [k, v] of Object.entries(headers)) copy.headers.set(k, v)
  return copy
}
