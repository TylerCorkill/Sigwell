import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  addMember,
  api,
  appEnv,
  createProject,
  resetDb,
  seedUser,
  type RevokeCall,
} from './helpers'

beforeEach(resetDb)

async function setup() {
  await seedUser('user_a', 'owner@example.com')
  await seedUser('user_ana', 'ana@example.com')
  await seedUser('user_gone', 'gone@example.com', true)
  const p = await createProject('user_a')
  return p.id
}

describe('GET members', () => {
  it('orders owner first then by created_at; missing user_cache gives nulls', async () => {
    const id = await setup()
    await addMember(id, 'user_late', 'viewer', Date.now() + 1000)
    await addMember(id, 'user_ana', 'viewer', Date.now() + 10)
    await addMember(id, 'user_adm', 'admin', Date.now() + 500)
    const { res, body } = await api('user_ana', 'GET', `/api/projects/${id}/members`)
    expect(res.status).toBe(200)
    expect(body.members.map((m: { userId: string }) => m.userId)).toEqual([
      'user_a',
      'user_ana',
      'user_adm',
      'user_late',
    ])
    expect(body.members[0]).toMatchObject({ email: 'owner@example.com', role: 'owner' })
    expect(body.members[2].role).toBe('admin')
    expect(body.members[3]).toMatchObject({ email: null, name: null, image: null })
    expect(new Date(body.members[0].addedAt).toISOString()).toBe(body.members[0].addedAt)
  })

  it('403 for non-members', async () => {
    const id = await setup()
    expect((await api('user_x', 'GET', `/api/projects/${id}/members`)).res.status).toBe(403)
  })
})

describe('POST members', () => {
  it('adds an existing user as viewer; email is trimmed and lower-cased', async () => {
    const id = await setup()
    const { res, body } = await api('user_a', 'POST', `/api/projects/${id}/members`, {
      body: { email: 'Ana@Example.com ' },
    })
    expect(res.status).toBe(201)
    expect(body.member).toMatchObject({
      userId: 'user_ana',
      email: 'ana@example.com',
      role: 'viewer',
    })
    const row = await env.DB.prepare(
      'SELECT role FROM members WHERE project_id = ? AND user_id = ?',
    )
      .bind(id, 'user_ana')
      .first<{ role: string }>()
    expect(row?.role).toBe('viewer')
  })

  it('404 user_not_found for unknown email and for a tombstoned user', async () => {
    const id = await setup()
    for (const email of ['nobody@example.com', 'gone@example.com']) {
      const { res, body } = await api('user_a', 'POST', `/api/projects/${id}/members`, {
        body: { email },
      })
      expect(res.status).toBe(404)
      expect(body.error.code).toBe('user_not_found')
      expect(body.error.message).toBe(
        'no Sigwell user with that email; ask them to sign in once, then add them',
      )
    }
  })

  it('409 already_member', async () => {
    const id = await setup()
    const { res, body } = await api('user_a', 'POST', `/api/projects/${id}/members`, {
      body: { email: 'owner@example.com' },
    })
    expect(res.status).toBe(409)
    expect(body.error.code).toBe('already_member')
  })

  it('400 invalid_body', async () => {
    const id = await setup()
    const bad: unknown[] = [
      {},
      { email: 5 },
      { email: 'ab' },
      { email: 'no-at-sign' },
      { email: 'a@b', x: 1 },
      { email: 'a@' + 'x'.repeat(260) },
    ]
    for (const body of bad) {
      const { res, body: b } = await api('user_a', 'POST', `/api/projects/${id}/members`, { body })
      expect(res.status).toBe(400)
      expect(b.error.code).toBe('invalid_body')
    }
  })

  it('viewer and non-member get 403', async () => {
    const id = await setup()
    await addMember(id, 'user_v', 'viewer')
    for (const u of ['user_v', 'user_x']) {
      const { res } = await api(u, 'POST', `/api/projects/${id}/members`, {
        body: { email: 'ana@example.com' },
      })
      expect(res.status).toBe(403)
    }
  })
})

describe('DELETE member', () => {
  it('removes the member, closes their live sockets', async () => {
    const id = await setup()
    await addMember(id, 'user_ana', 'viewer')
    const revokes: RevokeCall[] = []
    const { res } = await api('user_a', 'DELETE', `/api/projects/${id}/members/user_ana`, {
      env: appEnv(revokes),
    })
    expect(res.status).toBe(204)
    expect(revokes).toEqual([{ projectId: id, userId: 'user_ana' }])
    const left = await api('user_ana', 'GET', `/api/projects/${id}`)
    expect(left.res.status).toBe(403)
  })

  it('a failing revoke does not fail the request', async () => {
    const id = await setup()
    await addMember(id, 'user_ana', 'viewer')
    const { res } = await api('user_a', 'DELETE', `/api/projects/${id}/members/user_ana`, {
      env: appEnv([], true),
    })
    expect(res.status).toBe(204)
  })

  it('404 not_found for a non-member', async () => {
    const id = await setup()
    const { res, body } = await api('user_a', 'DELETE', `/api/projects/${id}/members/user_zzz`)
    expect(res.status).toBe(404)
    expect(body.error).toMatchObject({ code: 'not_found', message: 'member not found' })
  })

  it('409 last_owner; allowed when a second owner exists', async () => {
    const id = await setup()
    const only = await api('user_a', 'DELETE', `/api/projects/${id}/members/user_a`)
    expect(only.res.status).toBe(409)
    expect(only.body.error.code).toBe('last_owner')
    await addMember(id, 'user_o2', 'owner')
    const two = await api('user_a', 'DELETE', `/api/projects/${id}/members/user_a`)
    expect(two.res.status).toBe(204)
  })

  it('viewer and non-member get 403', async () => {
    const id = await setup()
    await addMember(id, 'user_v', 'viewer')
    for (const u of ['user_v', 'user_x']) {
      const { res } = await api(u, 'DELETE', `/api/projects/${id}/members/user_a`)
      expect(res.status).toBe(403)
    }
  })
})
