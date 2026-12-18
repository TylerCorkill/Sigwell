import { createDb } from '@analytics/db'
import { HttpError, json, jsonError, type Router } from '@analytics/http'
import {
  projectFromParam,
  requireAuth,
  requireRole,
  type AuthState,
  type RevokeApi,
} from '@analytics/auth'
import { invalidBody, iso, readObject } from './common'
import type { Member } from './projects-types'

const notFound = () => jsonError({ status: 404, code: 'not_found', message: 'member not found' })

export function registerMemberRoutes(app: Router<Env, AuthState>): void {
  const viewer = requireRole('viewer', (_r, p) => projectFromParam(p))
  const owner = requireRole('owner', (_r, p) => projectFromParam(p))

  app.get('/api/projects/:projectId/members', requireAuth(), viewer, async (ctx) => {
    const rows = await createDb(ctx.env.DB)
      .selectFrom('members')
      .leftJoin('user_cache', 'user_cache.user_id', 'members.user_id')
      .select([
        'members.user_id as user_id',
        'members.role as role',
        'members.created_at as created_at',
        'user_cache.email as email',
        'user_cache.name as name',
        'user_cache.image as image',
      ])
      .where('members.project_id', '=', ctx.params.projectId)
      .orderBy((eb) => eb.case().when('members.role', '=', 'owner').then(0).else(1).end())
      .orderBy('members.created_at')
      .orderBy('members.user_id')
      .execute()
    const members: Member[] = rows.map((r) => ({
      userId: r.user_id,
      email: r.email,
      name: r.name,
      image: r.image,
      role: r.role,
      addedAt: iso(r.created_at),
    }))
    return json({ ok: true, members })
  })

  app.post('/api/projects/:projectId/members', requireAuth(), owner, async (ctx) => {
    const body = await readObject(ctx.request, ['email'])
    const raw = body.email
    if (typeof raw !== 'string') throw invalidBody('"email" must be a string')
    const email = raw.trim().toLowerCase()
    if (email.length < 3 || email.length > 254 || !email.includes('@')) {
      throw invalidBody('"email" must be 3 to 254 characters and contain "@"')
    }
    const db = createDb(ctx.env.DB)
    const user = await db
      .selectFrom('user_cache')
      .select(['user_id', 'email', 'name', 'image'])
      .where('email', '=', email)
      .where('deleted_at', 'is', null)
      .executeTakeFirst()
    if (!user) {
      return jsonError({
        status: 404,
        code: 'user_not_found',
        message: 'no Sigwell user with that email; ask them to sign in once, then add them',
      })
    }
    const projectId = ctx.params.projectId
    const existing = await db
      .selectFrom('members')
      .select('user_id')
      .where('project_id', '=', projectId)
      .where('user_id', '=', user.user_id)
      .executeTakeFirst()
    if (existing) {
      throw new HttpError({
        status: 409,
        code: 'already_member',
        message: 'already a member of this project',
        retryable: false,
      })
    }
    const now = Date.now()
    await db
      .insertInto('members')
      .values({ project_id: projectId, user_id: user.user_id, role: 'viewer', created_at: now })
      .execute()
    const member: Member = {
      userId: user.user_id,
      email: user.email,
      name: user.name,
      image: user.image,
      role: 'viewer',
      addedAt: iso(now),
    }
    return json({ ok: true, member }, { status: 201 })
  })

  app.delete('/api/projects/:projectId/members/:userId', requireAuth(), owner, async (ctx) => {
    const { projectId, userId } = ctx.params
    const db = createDb(ctx.env.DB)
    const target = await db
      .selectFrom('members')
      .select('role')
      .where('project_id', '=', projectId)
      .where('user_id', '=', userId)
      .executeTakeFirst()
    if (!target) return notFound()
    if (target.role === 'owner') {
      const owners = await db
        .selectFrom('members')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .where('project_id', '=', projectId)
        .where('role', '=', 'owner')
        .executeTakeFirstOrThrow()
      if (Number(owners.n) <= 1) {
        throw new HttpError({
          status: 409,
          code: 'last_owner',
          message: 'a project needs at least one owner',
          retryable: false,
        })
      }
    }
    await db
      .deleteFrom('members')
      .where('project_id', '=', projectId)
      .where('user_id', '=', userId)
      .execute()
    // Close their live sockets (T15 RPC); failure is logged only.
    const ns = ctx.env.LIVE_DO
    ctx.exec.waitUntil(
      (async () => {
        try {
          const stub = ns.get(ns.idFromName(projectId)) as unknown as RevokeApi
          await stub.revoke(userId)
        } catch (err) {
          console.error(
            JSON.stringify({ msg: 'live revoke failed', projectId, userId, error: String(err) }),
          )
        }
      })(),
    )
    return new Response(null, { status: 204 })
  })
}
