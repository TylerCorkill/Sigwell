import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { sha256Hex } from '@analytics/db'
import { addMember, api, createProject, resetDb } from './helpers'

beforeEach(resetDb)

describe('POST /api/projects', () => {
  it('creates project, owner member and a Default production key', async () => {
    const { res, body } = await api('user_a', 'POST', '/api/projects', {
      body: { name: '  Acme Web App ' },
    })
    expect(res.status).toBe(201)
    expect(body.ok).toBe(true)
    expect(body.project).toMatchObject({ name: 'Acme Web App', role: 'owner' })
    expect(body.project.id).toMatch(/^prj_[0-9A-Za-z]{10,40}$/)
    expect(new Date(body.project.createdAt).toISOString()).toBe(body.project.createdAt)
    expect(body.writeKey).toMatchObject({ name: 'Default', environment: 'production' })
    expect(body.writeKey.key).toMatch(/^wk_live_[A-Za-z0-9]{32}$/)
    expect(body.writeKey.id).toMatch(/^key_[0-9A-Za-z]{10,40}$/)
    expect(body.writeKey.revokedAt).toBeNull()
    expect(JSON.stringify(body)).not.toContain('hmac')

    const p = await env.DB.prepare('SELECT * FROM projects WHERE id = ?')
      .bind(body.project.id)
      .first<Record<string, unknown>>()
    expect(p?.hmac_secret).toMatch(/^[0-9a-f]{64}$/)
    expect(p?.created_by).toBe('user_a')
    expect(typeof p?.created_at).toBe('number')
    const m = await env.DB.prepare('SELECT role FROM members WHERE project_id = ? AND user_id = ?')
      .bind(body.project.id, 'user_a')
      .first<{ role: string }>()
    expect(m?.role).toBe('owner')
    const k = await env.DB.prepare('SELECT * FROM api_keys WHERE project_id = ?')
      .bind(body.project.id)
      .all<Record<string, unknown>>()
    expect(k.results).toHaveLength(1)
    expect(k.results[0]).toMatchObject({
      kind: 'write',
      user_id: null,
      created_by: 'user_a',
      display_key: body.writeKey.key,
      key_prefix: body.writeKey.key.slice(0, 12),
      hash: await sha256Hex(body.writeKey.key),
      environment: 'production',
      allowed_origins: null,
      revoked_at: null,
    })
  })

  it('never returns hmac_secret from any endpoint', async () => {
    const { id } = await createProject('user_a')
    for (const path of [
      '/api/projects',
      `/api/projects/${id}`,
      `/api/projects/${id}/members`,
      `/api/projects/${id}/keys`,
    ]) {
      const { body } = await api('user_a', 'GET', path)
      expect(JSON.stringify(body)).not.toMatch(/hmac/i)
    }
  })

  it('400 invalid_body for bad names and bodies', async () => {
    const bad: unknown[] = [
      {},
      { name: '' },
      { name: '   ' },
      { name: 123 },
      { name: 'x'.repeat(81) },
      { name: 'ok', extra: 1 },
      [],
    ]
    for (const body of bad) {
      const { res, body: b } = await api('user_a', 'POST', '/api/projects', { body })
      expect(res.status).toBe(400)
      expect(b.error.code).toBe('invalid_body')
    }
    const { res } = await api('user_a', 'POST', '/api/projects', { raw: 'not json' })
    expect(res.status).toBe(400)
    const big = await api('user_a', 'POST', '/api/projects', { body: { name: 'a'.repeat(5000) } })
    expect(big.res.status).toBe(400)
    expect(big.body.error.code).toBe('invalid_body')
  })

  it('accepts an 80-char name', async () => {
    const { res } = await api('user_a', 'POST', '/api/projects', { body: { name: 'x'.repeat(80) } })
    expect(res.status).toBe(201)
  })

  it('403 without Origin, 401 without a session', async () => {
    const a = await api('user_a', 'POST', '/api/projects', { body: { name: 'x' }, origin: null })
    expect(a.res.status).toBe(403)
    expect(a.body.error.code).toBe('origin_not_allowed')
    const b = await api(null, 'POST', '/api/projects', { body: { name: 'x' } })
    expect(b.res.status).toBe(401)
  })

  it('409 project_limit on the 11th owned project; viewer memberships do not count', async () => {
    const other = await createProject('user_b')
    await addMember(other.id, 'user_a', 'viewer')
    for (let i = 0; i < 10; i++) await createProject('user_a', `P${i}`)
    const { res, body } = await api('user_a', 'POST', '/api/projects', {
      body: { name: 'one more' },
    })
    expect(res.status).toBe(409)
    expect(body.error.code).toBe('project_limit')
  })
})

describe('GET /api/projects', () => {
  it('lists only the caller projects, oldest first, with the caller role', async () => {
    const a1 = await createProject('user_a', 'First')
    await new Promise((r) => setTimeout(r, 5))
    const b1 = await createProject('user_b', 'Theirs')
    await addMember(b1.id, 'user_a', 'viewer')
    await new Promise((r) => setTimeout(r, 5))
    await createProject('user_c', 'Not mine')

    const { res, body } = await api('user_a', 'GET', '/api/projects')
    expect(res.status).toBe(200)
    expect(body.projects.map((p: { id: string }) => p.id)).toEqual([a1.id, b1.id])
    expect(body.projects.map((p: { role: string }) => p.role)).toEqual(['owner', 'viewer'])

    const none = await api('user_zzz', 'GET', '/api/projects')
    expect(none.body.projects).toEqual([])
  })

  it('excludes soft-deleted projects and treats them as unknown', async () => {
    const p = await createProject('user_a')
    await env.DB.prepare('UPDATE projects SET deleted_at = ? WHERE id = ?').bind(5, p.id).run()
    expect((await api('user_a', 'GET', '/api/projects')).body.projects).toEqual([])
    expect((await api('user_a', 'GET', `/api/projects/${p.id}`)).res.status).toBe(403)
  })
})

describe('GET /api/projects/:projectId', () => {
  it('owner and viewer can read; others get 403; bad id 400', async () => {
    const p = await createProject('user_a', 'Acme')
    await addMember(p.id, 'user_v', 'viewer')
    const owner = await api('user_a', 'GET', `/api/projects/${p.id}`)
    expect(owner.body.project).toMatchObject({ id: p.id, name: 'Acme', role: 'owner' })
    const viewer = await api('user_v', 'GET', `/api/projects/${p.id}`)
    expect(viewer.body.project.role).toBe('viewer')
    expect((await api('user_x', 'GET', `/api/projects/${p.id}`)).res.status).toBe(403)
    const unknown = await api('user_a', 'GET', '/api/projects/prj_01JZZZZZZZZZZZZZZZZZZZZZZZ')
    expect(unknown.res.status).toBe(403)
    const bad = await api('user_a', 'GET', '/api/projects/nope')
    expect(bad.res.status).toBe(400)
    expect(bad.body.error.code).toBe('invalid_project')
  })
})
