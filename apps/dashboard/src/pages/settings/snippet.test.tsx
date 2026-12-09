import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { npmSnippet, scriptTagSnippet } from '@analytics/sdk-web/snippet'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultKey } from './SnippetCard'
import { fakeServer, mountSettings, wkey } from './test-utils'

vi.mock('@clerk/clerk-react', async () => (await import('./clerk-mock')).clerkMock())

beforeEach(() => {
  vi.stubEnv('VITE_INGEST_HOST', 'https://ingest.test/')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const HOST = 'https://ingest.test'
const pre = () => document.querySelector('pre')!.textContent

describe('install snippet', () => {
  it('shows the T22 npm and script-tag snippets for the default key', async () => {
    const user = userEvent.setup()
    const s = fakeServer({
      keys: [
        wkey({ id: 'stg', name: 'Staging', environment: 'staging', key: 'wk_test_stg' }),
        wkey({ id: 'prod', name: 'Web', key: 'wk_live_prod' }),
      ],
    })
    await mountSettings(s)
    await screen.findByRole('tab', { name: 'npm' })
    expect(pre()).toBe(npmSnippet({ writeKey: 'wk_live_prod', host: HOST }))
    await user.click(screen.getByRole('tab', { name: 'Script tag' }))
    expect(pre()).toBe(
      scriptTagSnippet({
        writeKey: 'wk_live_prod',
        host: HOST,
        scriptUrl: `${location.origin}/sdk/${SDK_SCRIPT_FILE}`,
      }),
    )
    expect(screen.getByText(/point it at/).textContent).toContain(HOST)
  })

  it('lets you pick another key; revoking the picked key falls back to the default', async () => {
    const user = userEvent.setup()
    const s = fakeServer({
      keys: [
        wkey({ id: 'stg', name: 'Staging', environment: 'staging', key: 'wk_test_stg' }),
        wkey({ id: 'prod', name: 'Web', key: 'wk_live_prod' }),
      ],
    })
    await mountSettings(s)
    await screen.findByRole('tab', { name: 'npm' })
    await user.click(screen.getByRole('button', { name: /Write key/ }))
    await user.click(await screen.findByRole('option', { name: 'Staging · staging' }))
    await waitFor(() => expect(pre()).toBe(npmSnippet({ writeKey: 'wk_test_stg', host: HOST })))
    await user.click(screen.getByRole('button', { name: 'Revoke Staging' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Revoke key' }))
    await waitFor(() => expect(pre()).toBe(npmSnippet({ writeKey: 'wk_live_prod', host: HOST })))
    // One active key left: the selector is hidden.
    expect(screen.queryByRole('button', { name: /Write key/ })).toBeNull()
  })

  it('defaultKey: newest production, else newest', () => {
    const a = wkey({ id: 'a', environment: 'staging' })
    const b = wkey({ id: 'b', environment: 'production' })
    const c = wkey({ id: 'c', environment: 'production' })
    expect(defaultKey([a, b, c])?.id).toBe('b')
    expect(defaultKey([a])?.id).toBe('a')
    expect(defaultKey([])).toBeUndefined()
  })

  it('copies the snippet', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await mountSettings(fakeServer())
    await user.click(await screen.findByRole('button', { name: 'Copy snippet' }))
    expect(writeText).toHaveBeenCalledWith(npmSnippet({ writeKey: 'wk_live_one', host: HOST }))
    await screen.findByText('Copied')
  })

  it('all keys revoked: empty state, owner can open the create form', async () => {
    const user = userEvent.setup()
    const s = fakeServer({ keys: [wkey({ id: 'x', revokedAt: '2026-11-01T00:00:00.000Z' })] })
    await mountSettings(s)
    await screen.findByText('No active write key')
    expect(screen.getByText('Create a write key to get an install snippet.')).toBeTruthy()
    expect(screen.queryByRole('tab')).toBeNull()
    const card = screen.getByText('No active write key').closest('section')!
    await user.click(within(card).getByRole('button', { name: 'New write key' }))
    const name = await screen.findByLabelText('Name')
    await waitFor(() => expect(document.activeElement).toBe(name))
  })

  it('viewers get the snippet and copy but no create button in the empty state', async () => {
    const s = fakeServer({
      role: 'viewer',
      keys: [wkey({ id: 'x', revokedAt: '2026-11-01T00:00:00.000Z' })],
    })
    await mountSettings(s)
    await screen.findByText('No active write key')
    expect(screen.queryByRole('button', { name: 'New write key' })).toBeNull()
  })

  it('missing VITE_INGEST_HOST shows "Ingest host not configured"', async () => {
    vi.stubEnv('VITE_INGEST_HOST', '  ')
    await mountSettings(fakeServer())
    await screen.findByText('Ingest host not configured')
    expect(screen.getByText(/Set VITE_INGEST_HOST for this build/)).toBeTruthy()
    expect(screen.queryByRole('tab')).toBeNull()
  })

  it('copies the project id', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await mountSettings(fakeServer())
    await user.click(await screen.findByRole('button', { name: 'Copy project id' }))
    expect(writeText).toHaveBeenCalledWith('prj_a')
  })
})
