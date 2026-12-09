import { SDK_VERSION } from './version'

const UTM: Array<[string, string]> = [
  ['utm_source', 'source'],
  ['utm_medium', 'medium'],
  ['utm_campaign', 'name'],
  ['utm_term', 'term'],
  ['utm_content', 'content'],
]

export interface PageInfo {
  path: string
  url: string
  title: string
  referrer: string
  search: string
}

export function pageInfo(): PageInfo {
  return {
    path: location.pathname,
    url: location.href,
    title: document.title,
    referrer: document.referrer,
    search: location.search,
  }
}

/** Per-event `context.page` (empty strings omitted) and `context.campaign` (omitted if no utm_*). */
export function pageContext(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const page: Record<string, string> = {}
  const info = pageInfo()
  for (const k of Object.keys(info) as Array<keyof PageInfo>) if (info[k]) page[k] = info[k]
  out.page = page
  const q = new URLSearchParams(info.search)
  const campaign: Record<string, string> = {}
  for (const [from, to] of UTM) {
    const v = q.get(from)
    if (v) campaign[to] = v
  }
  if (Object.keys(campaign).length) out.campaign = campaign
  return out
}

/** Batch-level context computed at send time. */
export function batchContext(): Record<string, unknown> {
  const ctx: Record<string, unknown> = {
    library: { name: 'analytics-web', version: SDK_VERSION },
    userAgent: navigator.userAgent,
    locale: navigator.language,
  }
  try {
    ctx.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    /* no Intl timezone */
  }
  if (typeof screen !== 'undefined') {
    ctx.screen = {
      width: screen.width,
      height: screen.height,
      density: window.devicePixelRatio || 1,
    }
  }
  return ctx
}
