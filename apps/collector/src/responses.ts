import { jsonError } from '@analytics/http'

export const malformedBody = (message: string) =>
  jsonError({ status: 400, code: 'malformed_body', message, retryable: false })

/** Same text for missing, malformed, unknown, revoked and expired keys: don't leak which. */
export const unauthorized = () =>
  jsonError({
    status: 401,
    code: 'unauthorized',
    message: 'write key is invalid or revoked',
    retryable: false,
  })

export const originNotAllowed = (origin: string) =>
  jsonError({
    status: 403,
    code: 'origin_not_allowed',
    message: `origin ${origin} is not allowed for this key`,
    retryable: false,
  })

export const tooLarge = (message: string) =>
  jsonError({ status: 413, code: 'batch_too_large', message, retryable: true, split: true })

export const unavailable = (message: string) =>
  jsonError({ status: 503, code: 'unavailable', message, retryable: true, retryAfterSec: 5 })
