import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiError, fakeServer, mountSettings, wkey } from './test-utils'

vi.mock('@clerk/clerk-react', async () => (await import('./clerk-mock')).clerkMock())

afterEach(() => {
  vi.unstubAllGlobals()
})

const keys = () => [
  wkey({ id: 'stg', name: 'Staging site', environment: 'staging', key: 'wk_test_stg' }),
  wkey({ id: 'old', name: 'Old', revokedAt: '2026-11-01T00:00:00.000Z', key: 'wk_live_old' }),
]

describe('write keys card', () => {
  it('shows full keys with copy, and revoked keys struck through in a details', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    await mountSettings(fakeServer({ keys: keys() }))
    await screen.findByText('wk_test_stg')
    expect(screen.getByText('Created Dec 1, 2026')).toBeTruthy()
    const summary = screen.getByText('Revoked keys (1)')
    expect(summary).toBeTruthy()
    const revokedKey = screen.getByText('wk_live_old')
    expect(revokedKey.className).toContain('line-through')
    expect(screen.getByText('Revoked Nov 1, 2026')).toBeTruthy()
    // No server-key / PAT / origins UI in v0.
    expect(screen.queryByText(/server key|personal access|origins|last used/i)).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Copy key Staging site' }))
    expect(writeText).toHaveBeenCalledWith('wk_test_stg')
    await screen.findByText('Copied')
  })

  it('copy failure says Copy failed', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: async () => {
          throw new Error('denied')
        },
      },
    })
    await mountSettings(fakeServer({ keys: keys() }))
    await user.click(await screen.findByRole('button', { name: 'Copy key Staging site' }))
    await screen.findByText('Copy failed')
  })

  it('creates a key and highlights the new row', async () => {
    const user = userEvent.setup()
    const s = fakeServer({ keys: keys() })
    await mountSettings(s)
    await user.click(await screen.findByRole('button', { name: 'New write key' }))
    await user.type(screen.getByLabelText('Name'), ' iOS app ')
    await user.click(screen.getByRole('radio', { name: 'Staging' }))
    expect(screen.getByText('wk_live_', { selector: 'span' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Create key' }))
    await screen.findByText('wk_test_created')
    expect(s.calls).toContain(
      'POST /api/projects/prj_a/keys {"name":"iOS app","environment":"staging"}',
    )
    const row = screen.getByText('wk_test_created').closest('li')!
    expect(row.getAttribute('data-highlight')).toBe('true')
    expect(screen.queryByRole('form', { name: 'New write key' })).toBeNull()
  })

  it.each([
    [409, 'key_limit', 'This project already has 20 active write keys. Revoke one first.'],
    [400, 'invalid_body', 'Name must be 1–80 characters.'],
    [500, 'internal', "Couldn't save: boom"],
  ])('create error %i %s', async (status, code, expected) => {
    const user = userEvent.setup()
    const s = fakeServer({ keys: keys() })
    s.overrides['POST /api/projects/prj_a/keys'] = () => apiError(status, code, 'boom')
    await mountSettings(s)
    await user.click(await screen.findByRole('button', { name: 'New write key' }))
    await user.type(screen.getByLabelText('Name'), 'X')
    await user.click(screen.getByRole('button', { name: 'Create key' }))
    const alert = await screen.findByText(expected)
    expect(alert.closest('[role="alert"]')).toBeTruthy()
  })

  it('revokes a key and moves it to Revoked keys', async () => {
    const user = userEvent.setup()
    const s = fakeServer({ keys: keys() })
    await mountSettings(s)
    await user.click(await screen.findByRole('button', { name: 'Revoke Staging site' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Revoke Staging site?')).toBeTruthy()
    expect(within(dialog).getByText(/within about a minute/)).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: 'Revoke key' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await screen.findByText('Revoked keys (2)')
    expect(screen.getByText('wk_test_stg').className).toContain('line-through')
  })

  it('revoke not_found shows the message and 403 the permission text', async () => {
    const user = userEvent.setup()
    const s = fakeServer({ keys: keys() })
    s.overrides['DELETE /api/projects/prj_a/keys/stg'] = () => apiError(404, 'not_found', 'x')
    await mountSettings(s)
    await user.click(await screen.findByRole('button', { name: 'Revoke Staging site' }))
    let dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Revoke key' }))
    await within(dialog).findByText('This key no longer exists.')
    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())

    s.overrides['DELETE /api/projects/prj_a/keys/stg'] = () => apiError(403, 'forbidden', 'x')
    await user.click(screen.getByRole('button', { name: 'Revoke Staging site' }))
    dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Revoke key' }))
    await within(dialog).findByText(/You don't have permission to do that/)
  })
})
