import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { router } from '../../router'
import { initials } from './MembersCard'
import { apiError, fakeServer, ME, member, mountSettings, type FakeServer } from './test-utils'

vi.mock('@clerk/clerk-react', async () => (await import('./clerk-mock')).clerkMock())

afterEach(() => {
  vi.unstubAllGlobals()
})

function twoMembers(): FakeServer {
  return fakeServer({
    members: [
      member({ userId: ME, name: 'Ada Lovelace', email: 'ada@example.com', role: 'owner' }),
      member({ userId: 'user_b', email: 'bob@example.com', role: 'viewer' }),
      member({ userId: 'user_c', role: 'viewer' }),
    ],
  })
}

describe('initials', () => {
  it('uses name words, then email, then ?', () => {
    expect(initials({ name: 'ada lovelace byron', email: null })).toBe('AL')
    expect(initials({ name: null, email: 'bob@x.io' })).toBe('B')
    expect(initials({ name: null, email: null })).toBe('?')
  })
})

describe('members card (owner)', () => {
  it('lists members with (you), role badges and remove buttons', async () => {
    await mountSettings(twoMembers())
    await screen.findByText('Ada Lovelace')
    expect(screen.getByText('(you)')).toBeTruthy()
    expect(screen.getByText('owner', { selector: 'span' })).toBeTruthy()
    // Name falls back to email, then userId; no duplicate email line.
    expect(screen.getAllByText('bob@example.com')).toHaveLength(1)
    expect(screen.getByText('user_c')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remove Ada Lovelace' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remove bob@example.com' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remove user_c' })).toBeTruthy()
    expect(screen.getByText('Members are added as viewers.', { exact: false })).toBeTruthy()
  })

  it('adds a member by trimmed email and shows the server email', async () => {
    const user = userEvent.setup()
    const s = twoMembers()
    await mountSettings(s)
    await screen.findByText('Ada Lovelace')
    await user.type(screen.getByLabelText('Add a member by email'), '  New@Example.com ')
    await user.click(screen.getByRole('button', { name: 'Add as viewer' }))
    await screen.findByText('Added New@Example.com as a viewer.')
    expect(s.calls).toContain('POST /api/projects/prj_a/members {"email":"New@Example.com"}')
    expect((screen.getByLabelText('Add a member by email') as HTMLInputElement).value).toBe('')
    await screen.findByText('New@Example.com', { selector: 'div' })
  })

  it.each([
    [
      404,
      'user_not_found',
      'no Pulse user with that email; ask them to sign in once, then add them',
      'no Pulse user with that email; ask them to sign in once, then add them',
    ],
    [409, 'already_member', 'x', 'bob@example.com is already a member.'],
    [400, 'invalid_body', 'x', 'Enter a valid email address.'],
    [500, 'internal', 'boom', "Couldn't save: boom Request id: req_9"],
    [
      403,
      'forbidden',
      'nope',
      "You don't have permission to do that. Reload the page if your role changed. Request id: req_9",
    ],
  ])('add error %i %s', async (status, code, message, expected) => {
    const user = userEvent.setup()
    const s = twoMembers()
    s.overrides['POST /api/projects/prj_a/members'] = () => apiError(status, code, message, 'req_9')
    await mountSettings(s)
    await screen.findByText('Ada Lovelace')
    await user.type(screen.getByLabelText('Add a member by email'), 'bob@example.com')
    await user.click(screen.getByRole('button', { name: 'Add as viewer' }))
    await screen.findByText(expected)
    expect(screen.getByLabelText('Add a member by email').getAttribute('aria-invalid')).toBe('true')
  })

  it('network error on add shows the connection message', async () => {
    const user = userEvent.setup()
    const s = twoMembers()
    s.overrides['POST /api/projects/prj_a/members'] = () => {
      throw new TypeError('fail')
    }
    await mountSettings(s)
    await screen.findByText('Ada Lovelace')
    await user.type(screen.getByLabelText('Add a member by email'), 'bob@example.com')
    await user.click(screen.getByRole('button', { name: 'Add as viewer' }))
    await screen.findByText("Couldn't reach the server. Check your connection and try again.")
  })

  it('removes a member after confirming', async () => {
    const user = userEvent.setup()
    const s = twoMembers()
    await mountSettings(s)
    await user.click(await screen.findByRole('button', { name: 'Remove bob@example.com' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('Remove bob@example.com?')).toBeTruthy()
    expect(within(dialog).getByText(/including open Live pages/)).toBeTruthy()
    expect(within(dialog).queryByText(/You will lose access/)).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByText('Cancel')))
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(s.calls).toContain('DELETE /api/projects/prj_a/members/user_b')
    await waitFor(() => expect(screen.queryByText('bob@example.com')).toBeNull())
  })

  it('last_owner error stays in the dialog', async () => {
    const user = userEvent.setup()
    const s = twoMembers()
    s.overrides['DELETE /api/projects/prj_a/members/user_b'] = () =>
      apiError(409, 'last_owner', 'x')
    await mountSettings(s)
    await user.click(await screen.findByRole('button', { name: 'Remove bob@example.com' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await within(dialog).findByText('A project needs at least one owner. This is the last one.')
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeTruthy()
  })

  it('not_found on remove says so and refreshes the list', async () => {
    const user = userEvent.setup()
    const s = twoMembers()
    s.overrides['DELETE /api/projects/prj_a/members/user_b'] = () => {
      s.members = s.members.filter((m) => m.userId !== 'user_b')
      return apiError(404, 'not_found', 'x')
    }
    await mountSettings(s)
    await user.click(await screen.findByRole('button', { name: 'Remove bob@example.com' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await within(dialog).findByText('This person is no longer a member.')
    await waitFor(() => expect(screen.queryAllByText('bob@example.com')).toHaveLength(0))
  })

  it('403 on remove shows the permission message', async () => {
    const user = userEvent.setup()
    const s = twoMembers()
    s.overrides['DELETE /api/projects/prj_a/members/user_b'] = () => apiError(403, 'forbidden', 'x')
    await mountSettings(s)
    await user.click(await screen.findByRole('button', { name: 'Remove bob@example.com' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await within(dialog).findByText(/You don't have permission to do that/)
  })

  it('removing yourself warns, then leaves the project and goes home', async () => {
    const user = userEvent.setup()
    const s = twoMembers()
    await mountSettings(s)
    await user.click(await screen.findByRole('button', { name: 'Remove Ada Lovelace' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(/You will lose access to this project\./)).toBeTruthy()
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/p/prj_b/overview'))
  })
})

describe('members card (viewer)', () => {
  it('is read-only and shows the viewer note', async () => {
    const s = twoMembers()
    s.role = 'viewer'
    s.projects[0]!.role = 'viewer'
    await mountSettings(s)
    await screen.findByText('Ada Lovelace')
    expect(
      screen.getByText("You're a viewer. Ask an owner to add people or manage keys."),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull()
    expect(screen.queryByLabelText('Add a member by email')).toBeNull()
    expect(screen.queryByRole('button', { name: 'New write key' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Revoke/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Copy key Website' })).toBeTruthy()
  })
})
