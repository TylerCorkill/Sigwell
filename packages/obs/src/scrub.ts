// Event scrubbers. Types only from @sentry/core so browsers can import this entry
// ('@analytics/obs/scrub') without bundling @sentry/cloudflare.
import type { Event } from '@sentry/core'

const KEY_RE = /(wk|sk|pat)_(live|test)_[A-Za-z0-9]+/g
const ALLOWED_HEADERS = new Set(['content-type', 'content-length', 'origin', 'cf-ray'])

function redact(s: string): string {
  return s.replace(KEY_RE, '[key]')
}

function redactDeep(v: unknown): unknown {
  if (typeof v === 'string') return redact(v)
  if (Array.isArray(v)) return v.map(redactDeep)
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, val] of Object.entries(v)) out[k] = redactDeep(val)
    return out
  }
  return v
}

export function scrubEvent<T extends Event>(e: T): T | null {
  delete e.user
  if (e.message) e.message = redact(e.message)

  const req = e.request
  if (req) {
    delete req.cookies
    delete req.data
    delete req.query_string
    delete req.env
    if (req.headers) {
      const kept: Record<string, string> = {}
      for (const [k, v] of Object.entries(req.headers)) {
        if (ALLOWED_HEADERS.has(k.toLowerCase())) kept[k] = v
      }
      req.headers = kept
    }
    if (req.url) req.url = redact(req.url)
  }

  for (const ex of e.exception?.values ?? []) {
    if (ex.value) ex.value = redact(ex.value)
    for (const frame of ex.stacktrace?.frames ?? []) delete frame.vars
  }

  if (e.breadcrumbs) {
    e.breadcrumbs = e.breadcrumbs
      .filter((b) => b.category !== 'console')
      .map((b) => {
        if (b.message) b.message = redact(b.message)
        if (b.data) b.data = redactDeep(b.data) as typeof b.data
        return b
      })
  }

  if (e.extra) e.extra = redactDeep(e.extra) as typeof e.extra
  if (e.contexts) e.contexts = redactDeep(e.contexts) as typeof e.contexts
  return e
}

export function scrubBrowserEvent<T extends Event>(e: T): T | null {
  const out = scrubEvent(e)
  if (!out) return null
  if (out.request?.url) {
    out.request.url = out.request.url.split('?')[0]!.split('#')[0]!
  }
  if (out.breadcrumbs) out.breadcrumbs = out.breadcrumbs.filter((b) => b.category !== 'ui.input')
  return out
}
