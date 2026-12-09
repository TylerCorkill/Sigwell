import { describe, expect, it, vi } from 'vitest'

const captureException = vi.fn()
vi.mock('@sentry/react', () => ({
  captureException,
  init: vi.fn(),
  ErrorBoundary: () => null,
}))

const { reportChartsPanics } = await import('./observability')

describe('reportChartsPanics', () => {
  it('reports a charts panic to Sentry with the service tag', () => {
    let cb: ((e: { message: string; location?: string }) => void) | undefined
    reportChartsPanics((c) => {
      cb = c
    })
    expect(cb).toBeDefined()
    cb!({ message: 'boom' })
    expect(captureException).toHaveBeenCalledTimes(1)
    const [err, hint] = captureException.mock.calls[0]!
    expect((err as Error).message).toBe('charts panic: boom')
    expect(hint).toMatchObject({ tags: { service: 'charts' }, extra: { message: 'boom' } })
  })
})
