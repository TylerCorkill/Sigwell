import { Component, type ReactNode } from 'react'
import { act, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const order: string[] = []

// ClerkProvider + router live in App: mocked so no Clerk network access is needed.
vi.mock('./App', () => ({
  App: () => {
    order.push('render')
    return <div>app</div>
  },
}))
vi.mock('./observability', () => ({ initSentry: vi.fn(), SentryErrorBoundary: () => null }))

import type { BootstrapDeps } from './bootstrap'

const { renderApp } = await import('./bootstrap')

class TestBoundary extends Component<
  { fallback: ReactNode; children?: ReactNode },
  { hit: boolean }
> {
  state = { hit: false }
  static getDerivedStateFromError() {
    return { hit: true }
  }
  render() {
    return this.state.hit ? this.props.fallback : this.props.children
  }
}

afterEach(() => {
  order.length = 0
  vi.unstubAllEnvs()
  document.body.innerHTML = ''
})

async function mount(deps: Parameters<typeof renderApp>[1]) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  await act(async () => {
    renderApp(el, deps)
  })
}

describe('renderApp', () => {
  it('calls initSentry before anything renders', async () => {
    vi.stubEnv('VITE_CLERK_PUBLISHABLE_KEY', 'pk_test_x')
    const initSentry = vi.fn(() => {
      order.push('initSentry')
    })
    await mount({
      initSentry,
      SentryErrorBoundary: TestBoundary as unknown as BootstrapDeps['SentryErrorBoundary'],
    })
    expect(initSentry).toHaveBeenCalledTimes(1)
    expect(order[0]).toBe('initSentry')
    expect(order).toContain('render')
    expect(screen.getByText('app')).toBeTruthy()
  })

  it('shows the missing key error inside the boundary after initSentry', async () => {
    vi.stubEnv('VITE_CLERK_PUBLISHABLE_KEY', '')
    const initSentry = vi.fn()
    await mount({
      initSentry,
      SentryErrorBoundary: TestBoundary as unknown as BootstrapDeps['SentryErrorBoundary'],
    })
    expect(initSentry).toHaveBeenCalled()
    expect(screen.getByText(/Missing VITE_CLERK_PUBLISHABLE_KEY/)).toBeTruthy()
    expect(order).not.toContain('render')
  })

  it('shows CrashPage when a child throws during render', async () => {
    vi.stubEnv('VITE_CLERK_PUBLISHABLE_KEY', 'pk_test_x')
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    function Boom(): ReactNode {
      throw new Error('boom')
    }
    // The throwing child is the boundary's child: wrap the injected boundary to add it.
    const Boundary = ({ fallback, children }: { fallback: ReactNode; children?: ReactNode }) => (
      <TestBoundary fallback={fallback}>
        {children}
        <Boom />
      </TestBoundary>
    )
    await mount({ initSentry: vi.fn(), SentryErrorBoundary: Boundary })
    expect(screen.getByText('Something broke')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeTruthy()
    err.mockRestore()
  })
})
