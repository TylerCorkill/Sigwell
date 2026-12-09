import { describe, expect, it } from 'vitest'
import { sentryDebugAllowed } from './debug'

const req = (h?: string) =>
  new Request(
    'https://x.test/__debug/sentry',
    h === undefined ? {} : { headers: { 'x-pulse-debug': h } },
  )

describe('sentryDebugAllowed', () => {
  it('allows only a matching header on non-production with a token set', () => {
    expect(sentryDebugAllowed(req('t'), { ENVIRONMENT: 'preview', SENTRY_DEBUG_TOKEN: 't' })).toBe(
      true,
    )
    expect(sentryDebugAllowed(req('t'), { ENVIRONMENT: 'dev', SENTRY_DEBUG_TOKEN: 't' })).toBe(true)
  })
  it('rejects missing or wrong header', () => {
    expect(sentryDebugAllowed(req(), { ENVIRONMENT: 'preview', SENTRY_DEBUG_TOKEN: 't' })).toBe(
      false,
    )
    expect(sentryDebugAllowed(req('x'), { ENVIRONMENT: 'preview', SENTRY_DEBUG_TOKEN: 't' })).toBe(
      false,
    )
  })
  it('rejects when the token is unset or empty (even with an empty header)', () => {
    expect(sentryDebugAllowed(req(''), { ENVIRONMENT: 'preview', SENTRY_DEBUG_TOKEN: '' })).toBe(
      false,
    )
    expect(sentryDebugAllowed(req(''), { ENVIRONMENT: 'preview' })).toBe(false)
  })
  it('always rejects in production', () => {
    expect(
      sentryDebugAllowed(req('t'), { ENVIRONMENT: 'production', SENTRY_DEBUG_TOKEN: 't' }),
    ).toBe(false)
  })
})
