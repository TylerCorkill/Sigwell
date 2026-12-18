import { describe, expect, it, vi } from 'vitest'

vi.mock('@sentry/cloudflare', () => ({ captureException: vi.fn() }))

const { sentryOptions } = await import('./sentry')
const { scrubEvent } = await import('./scrub')

describe('sentryOptions', () => {
  it('is a no-op without a real DSN', () => {
    expect(
      sentryOptions({ SENTRY_DSN: 'unset', ENVIRONMENT: 'preview' }, 'query').dsn,
    ).toBeUndefined()
    expect(sentryOptions({ SENTRY_DSN: '', ENVIRONMENT: 'preview' }, 'query').dsn).toBeUndefined()
    expect(sentryOptions({ ENVIRONMENT: 'preview' }, 'query').dsn).toBeUndefined()
  })

  it('sets the documented options', () => {
    const o = sentryOptions(
      {
        SENTRY_DSN: 'https://k@o.ingest.sentry.io/1',
        ENVIRONMENT: 'preview',
        SENTRY_RELEASE: 'abc',
      },
      'live-do',
    )
    expect(o).toMatchObject({
      dsn: 'https://k@o.ingest.sentry.io/1',
      environment: 'preview',
      release: 'abc',
      sendDefaultPii: false,
      tracesSampleRate: 0,
      initialScope: { tags: { service: 'live-do' } },
    })
    expect(o.beforeSend).toBe(scrubEvent)
    expect((o.beforeSendTransaction as () => unknown)()).toBeNull()
  })
  it('wraps LiveDO RPC methods so their errors are reported as live-do', () => {
    const o = sentryOptions({ ENVIRONMENT: 'preview' }, 'live-do')
    expect(o.enableRpcTracePropagation).toBe(true)
    expect(o.rpcTracePropagationBindings).toEqual([])
    expect(
      sentryOptions({ ENVIRONMENT: 'preview' }, 'query').enableRpcTracePropagation,
    ).toBeUndefined()
  })
})
