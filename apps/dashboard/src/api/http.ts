export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly requestId?: string
  constructor(init: { status: number; code: string; message: string; requestId?: string }) {
    super(init.message)
    this.name = 'ApiError'
    this.status = init.status
    this.code = init.code
    this.requestId = init.requestId
  }
}

export type GetToken = () => Promise<string | null>

/** Set by the app (Clerk signOut). Called on any API 401. */
let onUnauthorized: (() => void) | null = null
let signingOut = false

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn
}

/** Only one sign-out is triggered even if several requests fail at once. */
export function handleUnauthorized(): void {
  if (signingOut || !onUnauthorized) return
  signingOut = true
  onUnauthorized()
}

export function __resetHttpForTests(): void {
  signingOut = false
  onUnauthorized = null
}

export interface ApiFetchOptions extends Omit<RequestInit, 'body'> {
  /** Serialised as JSON with Content-Type: application/json. */
  json?: unknown
}

export function createApiFetch(
  getToken: GetToken,
  fetchImpl: typeof fetch = (...a) => fetch(...a),
) {
  return async function apiFetch<T>(path: string, init: ApiFetchOptions = {}): Promise<T> {
    const { json, headers: initHeaders, ...rest } = init
    const headers = new Headers(initHeaders)
    const token = await getToken()
    if (token) headers.set('Authorization', `Bearer ${token}`)
    let body: string | undefined
    if (json !== undefined) {
      headers.set('Content-Type', 'application/json')
      body = JSON.stringify(json)
    }
    let res: Response
    try {
      res = await fetchImpl(path, { ...rest, headers, body, credentials: 'same-origin' })
    } catch {
      throw new ApiError({ status: 0, code: 'network', message: 'Could not reach the server' })
    }
    if (!res.ok) {
      const requestId = res.headers.get('x-request-id') ?? undefined
      let code = `http_${res.status}`
      let message = res.statusText
      try {
        const data = (await res.json()) as { error?: { code?: string; message?: string } }
        if (data?.error && typeof data.error === 'object') {
          code = data.error.code ?? code
          message = data.error.message ?? message
        }
      } catch {
        // not JSON: keep the http_<status> defaults
      }
      const err = new ApiError({ status: res.status, code, message, requestId })
      if (res.status === 401) handleUnauthorized()
      throw err
    }
    if (res.status === 204) return undefined as T
    return (await res.json()) as T
  }
}
