import { ApiError } from '../../api/http'

/** §7 error mapping (T17/T19 codes) for the result card. */
export function queryErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    switch (e.code) {
      case 'unavailable':
        return 'Analytics Engine is busy. Try again in a few seconds.'
      case 'upstream_error':
        return 'Analytics Engine returned an error.'
      case 'invalid_query':
      case 'too_many_buckets':
      case 'needs_duckdb':
        return e.message
    }
  }
  return "Couldn't run this query."
}
