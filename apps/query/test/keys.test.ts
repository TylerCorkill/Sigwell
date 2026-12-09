import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { sha256Hex } from '@analytics/db'
import { addMember, api, createProject, resetDb } from './helpers'

beforeEach(resetDb)

describe('POST keys', () => {
  it('staging key is wk_test_ and stored hashed with display_key', async () => {
    const p = await createProject('user_a')
    const { res, body } = await api('user_a', 'POST', `/api/projects/${p.id}/keys`, {
      body: { name: ' Staging site ', environment: 'staging' },
    })
    expect(res.status).toBe(201)
    expect(body.key).toMatchObject({
      name: 'Staging site',
      environment: 'staging',
      revokedAt: null,
    })
    expect(body.key.key).toMatch(/^wk_test_[A-Za-z0-9]{32}$/)
    const row = await env.DB.prepare('SELECT * FROM api_keys WHERE id = ?')
      .bind(body.key.id)
      .first<Record<string, unknown>>()
    expect(row).toMatchObject({
      kind: 'write',
      project_id: p.id,
      user_id: null,
      created_by: 'user_a',
      hash: await sha256Hex(body.key.key),
      display_key: body.key.key,
      key_prefix: body.key.key.slice(0, 12),
      environment: 'staging',
    })
    const prod = await api('user_a', 'POST', `/api/projects/${p.id}/keys`, {
      body: { name: 'Dev', environment: 'development' },
    })
    expect(prod.body.key.key).toMatch(/^wk_test_/)
    const live = await api('user_a', 'POST', `/api/projects/${p.id}/keys`, {
      body: { name: 'Web', environment: 'production' },
    })
    expect(live.body.key.key).toMatch(/^wk_live_/)
  })

  it('400 invalid_body', async () => {
    const p = await createProject('user_a')
    const bad: unknown[] = [
      { name: 'x' },
      { environment: 'production' },
      { name: 'x', environment: 'prod' },
      { name: 'x', environment: 1 },
      { name: 'y'.repeat(81), environment: 'production' },
      { name: '', environment: 'production' },
      { name: 'x', environment: 'production', extra: true },
    ]
    for (const body of bad) {
      const { res, body: b } = await api('user_a', 'POST', `/api/projects/${p.id}/keys`, { body })
      expect(res.status).toBe(400)
      expect(b.error.code).toBe('invalid_body')
    }
    const big = await api('user_a', 'POST', `/api/projects/${p.id}/keys`, {
      raw: JSON.stringify({ name: 'x', environment: 'production', pad: 'p'.repeat(5000) }),
    })
    expect(big.res.status).toBe(400)
  })

  it('409 key_limit on the 21st active key; revoking frees a slot', async () => {
    const p = await createProject('user_a') // 1 key already
    for (let i = 0; i < 19; i++) {
      const { res } = await api('user_a', 'POST', `/api/projects/${p.id}/keys`, {
        body: { name: `k${i}`, environment: 'production' },
      })
      expect(res.status).toBe(201)
    }
    const over = await api('user_a', 'POST', `/api/projects/${p.id}/keys`, {
      body: { name: 'k21', environment: 'production' },
    })
    expect(over.res.status).toBe(409)
    expect(over.body.error.code).toBe('key_limit')
    const list = await api('user_a', 'GET', `/api/projects/${p.id}/keys`)
    await api('user_a', 'DELETE', `/api/projects/${p.id}/keys/${list.body.keys[0].id}`)
    const again = await api('user_a', 'POST', `/api/projects/${p.id}/keys`, {
      body: { name: 'k21', environment: 'production' },
    })
    expect(again.res.status).toBe(201)
  })

  it('viewer, non-member and missing Origin are refused', async () => {
    const p = await createProject('user_a')
    await addMember(p.id, 'user_v', 'viewer')
    const body = { name: 'x', environment: 'production' }
    for (const u of ['user_v', 'user_x']) {
      expect((await api(u, 'POST', `/api/projects/${p.id}/keys`, { body })).res.status).toBe(403)
    }
    const noOrigin = await api('user_a', 'POST', `/api/projects/${p.id}/keys`, {
      body,
      origin: null,
    })
    expect(noOrigin.res.status).toBe(403)
  })
})

describe('GET keys', () => {
  it('lists newest first with the full key, revoked included; viewers allowed', async () => {
    const p = await createProject('user_a')
    await addMember(p.id, 'user_v', 'viewer')
    const second = await api('user_a', 'POST', `/api/projects/${p.id}/keys`, {
      body: { name: 'Second', environment: 'staging' },
    })
    await new Promise((r) => setTimeout(r, 3))
    const third = await api('user_a', 'POST', `/api/projects/${p.id}/keys`, {
      body: { name: 'Third', environment: 'development' },
    })
    await api('user_a', 'DELETE', `/api/projects/${p.id}/keys/${second.body.key.id}`)
    const { res, body } = await api('user_v', 'GET', `/api/projects/${p.id}/keys`)
    expect(res.status).toBe(200)
    expect(body.keys).toHaveLength(3)
    expect(body.keys[0].id).toBe(third.body.key.id)
    expect(body.keys[0].key).toBe(third.body.key.key)
    expect(body.keys.map((k: { name: string }) => k.name)).toEqual(['Third', 'Second', 'Default'])
    expect(body.keys[1].revokedAt).not.toBeNull()
    expect((await api('user_x', 'GET', `/api/projects/${p.id}/keys`)).res.status).toBe(403)
  })

  it('lists write keys only (server keys and other projects are excluded)', async () => {
    const p = await createProject('user_a')
    const other = await createProject('user_b')
    await env.DB.prepare(
      `INSERT INTO api_keys (id, kind, project_id, name, hash, key_prefix, created_at)
       VALUES ('key_01JSERVERSERVERSERVER0001', 'server', ?, 'srv', ?, 'sk_live_xxxx', 1)`,
    )
      .bind(p.id, 'a'.repeat(64))
      .run()
    const { body } = await api('user_a', 'GET', `/api/projects/${p.id}/keys`)
    expect(body.keys).toHaveLength(1)
    expect(body.keys[0].key).toBe(p.key)
    expect(body.keys[0].key).not.toBe(other.key)
  })
})

describe('DELETE key', () => {
  it('soft-revokes, is idempotent, and keeps the row', async () => {
    const p = await createProject('user_a')
    const created = await api('user_a', 'GET', `/api/projects/${p.id}/keys`)
    const id = created.body.keys[0].id
    const first = await api('user_a', 'DELETE', `/api/projects/${p.id}/keys/${id}`)
    expect(first.res.status).toBe(200)
    expect(first.body.key.id).toBe(id)
    expect(first.body.key.revokedAt).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/)
    await new Promise((r) => setTimeout(r, 3))
    const second = await api('user_a', 'DELETE', `/api/projects/${p.id}/keys/${id}`)
    expect(second.res.status).toBe(200)
    expect(second.body.key).toEqual(first.body.key)
    const row = await env.DB.prepare('SELECT revoked_at FROM api_keys WHERE id = ?')
      .bind(id)
      .first<{ revoked_at: number }>()
    expect(typeof row?.revoked_at).toBe('number')
  })

  it('404 for unknown keys and keys of another project', async () => {
    const p = await createProject('user_a')
    const other = await createProject('user_b')
    const otherKeys = await api('user_b', 'GET', `/api/projects/${other.id}/keys`)
    for (const keyId of ['key_01JNOPENOPENOPENOPENOPE0', otherKeys.body.keys[0].id]) {
      const { res, body } = await api('user_a', 'DELETE', `/api/projects/${p.id}/keys/${keyId}`)
      expect(res.status).toBe(404)
      expect(body.error).toMatchObject({ code: 'not_found', message: 'key not found' })
    }
    const still = await api('user_b', 'GET', `/api/projects/${other.id}/keys`)
    expect(still.body.keys[0].revokedAt).toBeNull()
  })

  it('viewer and non-member get 403', async () => {
    const p = await createProject('user_a')
    await addMember(p.id, 'user_v', 'viewer')
    const list = await api('user_a', 'GET', `/api/projects/${p.id}/keys`)
    for (const u of ['user_v', 'user_x']) {
      const { res } = await api(u, 'DELETE', `/api/projects/${p.id}/keys/${list.body.keys[0].id}`)
      expect(res.status).toBe(403)
    }
  })
})

describe('collector compatibility', () => {
  it('a created key resolves by hash the way the collector looks it up', async () => {
    const p = await createProject('user_a')
    const row = await env.DB.prepare(
      'SELECT k.id, k.project_id, k.kind, k.environment, k.revoked_at FROM api_keys k WHERE k.hash = ?',
    )
      .bind(await sha256Hex(p.key))
      .first<Record<string, unknown>>()
    expect(row).toMatchObject({ project_id: p.id, kind: 'write', environment: 'production' })
  })
})
