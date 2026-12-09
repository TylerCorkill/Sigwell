import { createDb, newId, PUBLIC_PROJECT_COLUMNS, randomHex } from '@analytics/db'
import { HttpError, json, type Router } from '@analytics/http'
import { projectFromParam, requireAuth, requireRole, type AuthState } from '@analytics/auth'
import { iso, MAX_OWNED_PROJECTS, nameField, readObject } from './common'
import { buildWriteKey, registerKeyRoutes } from './keys'
import { registerMemberRoutes } from './members'
import type { ProjectSummary } from './projects-types'

/** Mounts every `/api/projects` route (T21): projects, members and write keys. */
export function registerProjectRoutes(app: Router<Env, AuthState>): void {
  app.get('/api/projects', requireAuth(), async (ctx) => {
    const rows = await createDb(ctx.env.DB)
      .selectFrom('members')
      .innerJoin('projects', 'projects.id', 'members.project_id')
      .select([
        'projects.id as id',
        'projects.name as name',
        'projects.created_at as created_at',
        'members.role as role',
      ])
      .where('members.user_id', '=', ctx.state.auth?.userId ?? '')
      .where('projects.deleted_at', 'is', null)
      .orderBy('projects.created_at')
      .orderBy('projects.id')
      .execute()
    const projects: ProjectSummary[] = rows.map((r) => ({
      id: r.id,
      name: r.name,
      role: r.role === 'owner' ? 'owner' : 'viewer',
      createdAt: iso(r.created_at),
    }))
    return json({ ok: true, projects })
  })

  app.post('/api/projects', requireAuth(), async (ctx) => {
    const body = await readObject(ctx.request, ['name'])
    const name = nameField(body)
    const userId = ctx.state.auth?.userId ?? ''
    const owned = await createDb(ctx.env.DB)
      .selectFrom('members')
      .innerJoin('projects', 'projects.id', 'members.project_id')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('members.user_id', '=', userId)
      .where('members.role', '=', 'owner')
      .where('projects.deleted_at', 'is', null)
      .executeTakeFirstOrThrow()
    if (Number(owned.n) >= MAX_OWNED_PROJECTS) {
      throw new HttpError({
        status: 409,
        code: 'project_limit',
        message: `at most ${MAX_OWNED_PROJECTS} owned projects`,
        retryable: false,
      })
    }
    const now = Date.now()
    const id = newId('prj')
    const { row: k, key } = await buildWriteKey(id, userId, 'Default', 'production', now)
    const d1 = ctx.env.DB
    await d1.batch([
      d1
        .prepare(
          'INSERT INTO projects (id, name, hmac_secret, created_by, created_at) VALUES (?, ?, ?, ?, ?)',
        )
        .bind(id, name, randomHex(32), userId, now),
      d1
        .prepare('INSERT INTO members (project_id, user_id, role, created_at) VALUES (?, ?, ?, ?)')
        .bind(id, userId, 'owner', now),
      d1
        .prepare(
          `INSERT INTO api_keys (id, kind, project_id, user_id, name, hash, display_key, key_prefix, environment, allowed_origins, scopes, created_by, created_at, expires_at, revoked_at)
           VALUES (?, 'write', ?, NULL, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, NULL)`,
        )
        .bind(k.id, id, k.name, k.hash, k.display_key, k.key_prefix, k.environment, userId, now),
    ])
    const project: ProjectSummary = { id, name, role: 'owner', createdAt: iso(now) }
    return json({ ok: true, project, writeKey: key }, { status: 201 })
  })

  app.get(
    '/api/projects/:projectId',
    requireAuth(),
    requireRole('viewer', (_r, p) => projectFromParam(p)),
    async (ctx) => {
      const row = await createDb(ctx.env.DB)
        .selectFrom('projects')
        .select(PUBLIC_PROJECT_COLUMNS)
        .where('id', '=', ctx.params.projectId)
        .where('deleted_at', 'is', null)
        .executeTakeFirstOrThrow()
      const project: ProjectSummary = {
        id: row.id,
        name: row.name,
        role: ctx.state.project?.role === 'owner' ? 'owner' : 'viewer',
        createdAt: iso(row.created_at),
      }
      return json({ ok: true, project })
    },
  )

  registerMemberRoutes(app)
  registerKeyRoutes(app)
}
