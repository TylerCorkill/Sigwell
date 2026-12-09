import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import {
  PUBLIC_PROJECT_COLUMNS,
  TABLE_COLUMNS,
  createDb,
  newId,
  randomHex,
  sha256Hex,
  type Database,
  type NewApiKey,
} from '../src'

const NOW = 1765152000000

async function addProject(id = newId('prj')) {
  const db = createDb(env.DB)
  await db
    .insertInto('projects')
    .values({
      id,
      name: 'Acme',
      hmac_secret: randomHex(32),
      created_by: 'user_a',
      created_at: NOW,
      deleted_at: null,
    })
    .execute()
  return { db, id }
}

async function writeKey(projectId: string, over: Partial<NewApiKey> = {}): Promise<NewApiKey> {
  const id = newId('key')
  return {
    id,
    kind: 'write',
    project_id: projectId,
    user_id: null,
    name: 'web',
    hash: await sha256Hex(id),
    display_key: 'wk_live_x',
    key_prefix: 'wk_live_x',
    environment: 'production',
    allowed_origins: null,
    scopes: null,
    created_by: null,
    created_at: NOW,
    expires_at: null,
    revoked_at: null,
    ...over,
  }
}

describe('schema', () => {
  it('matches TABLE_COLUMNS (drift test)', async () => {
    for (const table of Object.keys(TABLE_COLUMNS) as (keyof Database)[]) {
      const { results } = await env.DB.prepare(`PRAGMA table_info(${table})`).all<{
        name: string
      }>()
      expect(results.map((r) => r.name).sort(), table).toEqual([...TABLE_COLUMNS[table]].sort())
    }
  })

  it('has no v1 tables', async () => {
    const { results } = await env.DB.prepare(
      "select name from sqlite_master where type='table' and name not like '\\_%' escape '\\' and name not like 'sqlite\\_%' escape '\\' and name != 'd1_migrations'",
    ).all<{ name: string }>()
    expect(results.map((r) => r.name).sort()).toEqual([
      'api_keys',
      'members',
      'projects',
      'user_cache',
    ])
  })

  it('PUBLIC_PROJECT_COLUMNS is projects minus hmac_secret', () => {
    expect([...PUBLIC_PROJECT_COLUMNS]).toEqual(
      TABLE_COLUMNS.projects.filter((c) => c !== 'hmac_secret'),
    )
  })

  it('round-trips a project, member and write key', async () => {
    const { db, id } = await addProject()
    await db
      .insertInto('members')
      .values({ project_id: id, user_id: 'user_a', role: 'owner', created_at: NOW })
      .execute()
    const key = await writeKey(id, { allowed_origins: '["https://acme.example"]' })
    await db.insertInto('api_keys').values(key).execute()

    const p = await db
      .selectFrom('projects')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    expect(p.hmac_secret).toMatch(/^[0-9a-f]{64}$/)
    expect(p.created_at).toBe(NOW)
    expect(p.deleted_at).toBeNull()
    const m = await db
      .selectFrom('members')
      .selectAll()
      .where('project_id', '=', id)
      .executeTakeFirstOrThrow()
    expect(m.role).toBe('owner')
    const k = await db
      .selectFrom('api_keys')
      .selectAll()
      .where('hash', '=', key.hash)
      .executeTakeFirstOrThrow()
    expect(k).toMatchObject({
      kind: 'write',
      project_id: id,
      environment: 'production',
      allowed_origins: '["https://acme.example"]',
      revoked_at: null,
    })
    const pub = await db
      .selectFrom('projects')
      .select(PUBLIC_PROJECT_COLUMNS)
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    expect('hmac_secret' in pub).toBe(false)
  })

  describe('constraints', () => {
    it('rejects an unknown role', async () => {
      const { db, id } = await addProject()
      await expect(
        db
          .insertInto('members')
          // @ts-expect-error invalid role on purpose
          .values({ project_id: id, user_id: 'user_a', role: 'superuser', created_at: NOW })
          .execute(),
      ).rejects.toThrow()
    })

    it('rejects a write key without project_id', async () => {
      const db = createDb(env.DB)
      await expect(
        db
          .insertInto('api_keys')
          .values(await writeKey('x', { project_id: null }))
          .execute(),
      ).rejects.toThrow()
    })

    it('rejects a write key with a user_id', async () => {
      const { db, id } = await addProject()
      await expect(
        db
          .insertInto('api_keys')
          .values(await writeKey(id, { user_id: 'user_a' }))
          .execute(),
      ).rejects.toThrow()
    })

    it('rejects a pat with a project_id', async () => {
      const { db, id } = await addProject()
      await expect(
        db
          .insertInto('api_keys')
          .values(await writeKey(id, { kind: 'pat', user_id: 'user_a', display_key: null }))
          .execute(),
      ).rejects.toThrow()
    })

    it('accepts a pat with a user_id and no project', async () => {
      const db = createDb(env.DB)
      await db
        .insertInto('api_keys')
        .values(
          await writeKey('x', {
            kind: 'pat',
            project_id: null,
            user_id: 'user_a',
            display_key: null,
          }),
        )
        .execute()
    })

    it('rejects a server key with display_key', async () => {
      const { db, id } = await addProject()
      await expect(
        db
          .insertInto('api_keys')
          .values(await writeKey(id, { kind: 'server' }))
          .execute(),
      ).rejects.toThrow()
    })

    it('rejects a duplicate hash', async () => {
      const { db, id } = await addProject()
      const a = await writeKey(id)
      await db.insertInto('api_keys').values(a).execute()
      const b = await writeKey(id, { hash: a.hash })
      await expect(db.insertInto('api_keys').values(b).execute()).rejects.toThrow()
    })

    it('cascades project deletion to members and api_keys', async () => {
      const { db, id } = await addProject()
      await db
        .insertInto('members')
        .values({ project_id: id, user_id: 'user_a', role: 'owner', created_at: NOW })
        .execute()
      await db
        .insertInto('api_keys')
        .values(await writeKey(id))
        .execute()
      await db.deleteFrom('projects').where('id', '=', id).execute()
      expect(
        await db.selectFrom('members').selectAll().where('project_id', '=', id).execute(),
      ).toHaveLength(0)
      expect(
        await db.selectFrom('api_keys').selectAll().where('project_id', '=', id).execute(),
      ).toHaveLength(0)
    })

    it("rejects project id '42'", async () => {
      await expect(addProject('42')).rejects.toThrow()
    })
  })
})
