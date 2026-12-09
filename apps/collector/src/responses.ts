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

/** 429 for the per-key limit; `retryAfterSec` also becomes the Retry-After header. */
export const rateLimited = (limit: number, periodSec: number, retryAfterSec = periodSec) =>
  jsonError({
    status: 429,
    code: 'rate_limited',
    message: `write key over ${limit} batches per ${periodSec}s`,
    retryable: true,
    retryAfterSec,
  })

/** 429 for the pre-auth unknown-key guard. */
export const authGuardLimited = (retryAfterSec: number) =>
  jsonError({
    status: 429,
    code: 'rate_limited',
    message: 'too many unknown-key lookups from this address',
    retryable: true,
    retryAfterSec,
  })

export const unavailable = (message: string) =>
  jsonError({ status: 503, code: 'unavailable', message, retryable: true, retryAfterSec: 5 })
