import { createDb, newId, randomBase62, sha256Hex, type ApiKey } from '@analytics/db'
import { HttpError, json, jsonError, type Router } from '@analytics/http'
import { projectFromParam, requireAuth, requireRole, type AuthState } from '@analytics/auth'
import {
  ENVIRONMENTS,
  invalidBody,
  KEY_COLUMNS,
  MAX_ACTIVE_WRITE_KEYS,
  nameField,
  readObject,
  toWriteKey,
} from './common'
import type { WriteKey } from './projects-types'

type Environment = ApiKey['environment']

/** A fresh write key: the D1 row to insert and its API shape. */
export async function buildWriteKey(
  projectId: string,
  createdBy: string,
  name: string,
  environment: Environment,
  now: number,
): Promise<{ row: ApiKey; key: WriteKey }> {
  const full = (environment === 'production' ? 'wk_live_' : 'wk_test_') + randomBase62(32)
  const row: ApiKey = {
    id: newId('key'),
    kind: 'write',
    project_id: projectId,
    user_id: null,
    name,
    hash: await sha256Hex(full), // what the collector (T09) looks up
    display_key: full,
    key_prefix: full.slice(0, 12),
    environment,
    allowed_origins: null,
    scopes: null,
    created_by: createdBy,
    created_at: now,
    expires_at: null,
    revoked_at: null,
  }
  return { row, key: toWriteKey(row) }
}

const notFound = () => jsonError({ status: 404, code: 'not_found', message: 'key not found' })

export function registerKeyRoutes(app: Router<Env, AuthState>): void {
  const viewer = requireRole('viewer', (_r, p) => projectFromParam(p))
  const owner = requireRole('owner', (_r, p) => projectFromParam(p))

  app.get('/api/projects/:projectId/keys', requireAuth(), viewer, async (ctx) => {
    const rows = await createDb(ctx.env.DB)
      .selectFrom('api_keys')
      .select(KEY_COLUMNS)
      .where('project_id', '=', ctx.params.projectId)
      .where('kind', '=', 'write')
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .execute()
    return json({ ok: true, keys: rows.map(toWriteKey) })
  })

  app.post('/api/projects/:projectId/keys', requireAuth(), owner, async (ctx) => {
    const body = await readObject(ctx.request, ['name', 'environment'])
    const name = nameField(body)
    const environment = body.environment
    if (
      typeof environment !== 'string' ||
      !(ENVIRONMENTS as readonly string[]).includes(environment)
    ) {
      throw invalidBody('"environment" must be production, staging or development')
    }
    const projectId = ctx.params.projectId
    const db = createDb(ctx.env.DB)
    const active = await db
      .selectFrom('api_keys')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('project_id', '=', projectId)
      .where('kind', '=', 'write')
      .where('revoked_at', 'is', null)
      .executeTakeFirstOrThrow()
    if (Number(active.n) >= MAX_ACTIVE_WRITE_KEYS) {
      throw new HttpError({
        status: 409,
        code: 'key_limit',
        message: `at most ${MAX_ACTIVE_WRITE_KEYS} active write keys per project; revoke one first`,
        retryable: false,
      })
    }
    const { row, key } = await buildWriteKey(
      projectId,
      ctx.state.auth?.userId ?? '',
      name,
      environment as Environment,
      Date.now(),
    )
    await db.insertInto('api_keys').values(row).execute()
    return json({ ok: true, key }, { status: 201 })
  })

  app.delete('/api/projects/:projectId/keys/:keyId', requireAuth(), owner, async (ctx) => {
    const { projectId, keyId } = ctx.params
    const db = createDb(ctx.env.DB)
    const find = () =>
      db
        .selectFrom('api_keys')
        .select(KEY_COLUMNS)
        .where('id', '=', keyId)
        .where('project_id', '=', projectId)
        .where('kind', '=', 'write')
        .executeTakeFirst()
    const row = await find()
    if (!row) return notFound()
    if (row.revoked_at !== null) return json({ ok: true, key: toWriteKey(row) })
    await db
      .updateTable('api_keys')
      .set({ revoked_at: Date.now() })
      .where('id', '=', keyId)
      .where('revoked_at', 'is', null)
      .execute()
    const fresh = await find()
    return json({ ok: true, key: toWriteKey(fresh ?? row) })
  })
}
