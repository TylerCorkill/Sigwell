import { ApiError } from '../../api/http'

export interface ErrorText {
  message: string
  requestId?: string
}

/** The generic mutation error used across the Members & keys page (ticket section 6). */
export function genericError(e: unknown): ErrorText {
  if (e instanceof ApiError) {
    if (e.status === 0) {
      return { message: "Couldn't reach the server. Check your connection and try again." }
    }
    if (e.status === 403) {
      return {
        message: "You don't have permission to do that. Reload the page if your role changed.",
        requestId: e.requestId,
      }
    }
    return { message: `Couldn't save: ${e.message}`, requestId: e.requestId }
  }
  return { message: `Couldn't save: ${e instanceof Error ? e.message : String(e)}` }
}

export function isApiError(e: unknown, status: number, code: string): boolean {
  return e instanceof ApiError && e.status === status && e.code === code
}

/** "MMM D, YYYY" in UTC. */
export function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  })
}
