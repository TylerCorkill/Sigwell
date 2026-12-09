import { verifyWebhook } from '@clerk/backend/webhooks'
import { json, jsonError } from '@analytics/http'
import type { RevokeApi } from './types'

/** The slice of a Durable Object namespace the webhook uses (a real `DurableObjectNamespace` fits). */
export interface LiveDoNamespace {
  idFromName(name: string): DurableObjectId
  get(id: DurableObjectId): unknown
}

export interface WebhookEnv {
  DB: D1Database
  LIVE_DO: LiveDoNamespace
  CLERK_WEBHOOK_SECRET: string
}

interface ClerkUserData {
  id?: unknown
  first_name?: unknown
  last_name?: unknown
  image_url?: unknown
  primary_email_address_id?: unknown
  email_addresses?: unknown
}

const ignored = () => json({ ok: true, ignored: true })
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)

function log(level: 'warn' | 'error', fields: Record<string, unknown>) {
  console[level](JSON.stringify(fields))
}

function primaryEmail(data: ClerkUserData): string | null {
  if (!Array.isArray(data.email_addresses)) return null
  const hit = (data.email_addresses as Array<Record<string, unknown>>).find(
    (e) => e && e.id === data.primary_email_address_id,
  )
  return str(hit?.email_address)?.toLowerCase() ?? null
}

function fullName(data: ClerkUserData): string | null {
  return str(`${str(data.first_name) ?? ''} ${str(data.last_name) ?? ''}`.trim())
}

async function projectsOf(db: D1Database, userId: string): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT project_id FROM members WHERE user_id = ?')
    .bind(userId)
    .all<{ project_id: string }>()
  return results.map((r) => r.project_id)
}

/** Fire-and-forget (via waitUntil): close the user's sockets on each project. A failure is logged, not retried. */
function revokeSockets(
  env: WebhookEnv,
  ctx: ExecutionContext,
  userId: string,
  projectIds: string[],
): void {
  if (projectIds.length === 0) return
  ctx.waitUntil(
    Promise.all(
      projectIds.map(async (projectId) => {
        try {
          const stub = env.LIVE_DO.get(env.LIVE_DO.idFromName(projectId)) as RevokeApi
          await stub.revoke(userId)
        } catch (err) {
          log('error', { msg: 'live_revoke_failed', project_id: projectId, error: String(err) })
        }
      }),
    ),
  )
}

async function upsertUser(env: WebhookEnv, data: ClerkUserData, now: number): Promise<void> {
  const userId = str(data.id)
  if (!userId) return
  // A row with deleted_at set stays untouched: a late `updated` must not resurrect a deleted user.
  await env.DB.prepare(
    `INSERT INTO user_cache (user_id, email, name, image, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET email = excluded.email, name = excluded.name,
       image = excluded.image, updated_at = excluded.updated_at
     WHERE user_cache.deleted_at IS NULL`,
  )
    .bind(userId, primaryEmail(data), fullName(data), str(data.image_url), now)
    .run()
}

async function deleteUser(
  env: WebhookEnv,
  ctx: ExecutionContext,
  userId: string,
  now: number,
): Promise<void> {
  const db = env.DB
  // (a) read before the batch removes the rows
  const projectIds = await projectsOf(db, userId)
  const { results: orphaned } = await db
    .prepare(
      `SELECT m.project_id FROM members m WHERE m.user_id = ?1 AND m.role = 'owner'
       AND NOT EXISTS (SELECT 1 FROM members o WHERE o.project_id = m.project_id
                       AND o.role = 'owner' AND o.user_id <> ?1)`,
    )
    .bind(userId)
    .all<{ project_id: string }>()

  // (b) one transaction; throws (-> 500, no revoke) if it fails
  await db.batch([
    db.prepare('DELETE FROM members WHERE user_id = ?').bind(userId),
    db
      .prepare(
        `UPDATE api_keys SET revoked_at = ? WHERE user_id = ? AND kind = 'pat' AND revoked_at IS NULL`,
      )
      .bind(now, userId),
    // anonymise, or insert a tombstone when there is no row yet; keep the first deleted_at on replays
    db
      .prepare(
        `INSERT INTO user_cache (user_id, email, name, image, updated_at, deleted_at)
         VALUES (?1, NULL, NULL, NULL, ?2, ?2)
         ON CONFLICT(user_id) DO UPDATE SET email = NULL, name = NULL, image = NULL,
           updated_at = excluded.updated_at,
           deleted_at = COALESCE(user_cache.deleted_at, excluded.deleted_at)`,
      )
      .bind(userId, now),
  ])

  for (const { project_id } of orphaned) log('warn', { msg: 'project_without_owner', project_id })
  // (c) only after the batch succeeded
  revokeSockets(env, ctx, userId, projectIds)
}

/** `POST /api/webhooks/clerk`: public route, authenticated by the Svix signature only. */
export async function handleClerkWebhook(
  request: Request,
  env: WebhookEnv,
  ctx: ExecutionContext,
): Promise<Response> {
  let event: { type: string; data: unknown }
  try {
    // verifyWebhook reads the raw body text itself and checks id/timestamp/signature (5 min tolerance)
    event = (await verifyWebhook(request, { signingSecret: env.CLERK_WEBHOOK_SECRET })) as {
      type: string
      data: unknown
    }
  } catch {
    return jsonError({ status: 400, code: 'invalid_signature', message: 'invalid signature' })
  }

  const now = Date.now()
  const data = (event.data ?? {}) as ClerkUserData & { user_id?: unknown }
  try {
    switch (event.type) {
      case 'user.created':
      case 'user.updated':
        if (!str(data.id)) break
        await upsertUser(env, data, now)
        return json({ ok: true })
      case 'user.deleted': {
        const userId = str(data.id)
        if (!userId) break
        await deleteUser(env, ctx, userId, now)
        return json({ ok: true })
      }
      case 'session.revoked':
      case 'session.ended': {
        const userId = str(data.user_id)
        if (!userId) break
        revokeSockets(env, ctx, userId, await projectsOf(env.DB, userId))
        return json({ ok: true })
      }
      default:
        return ignored()
    }
  } catch (err) {
    log('error', { msg: 'clerk_webhook_failed', type: event.type, error: String(err) })
    return jsonError({
      status: 500,
      code: 'internal_error',
      message: 'internal error',
      retryable: true,
    })
  }
  log('warn', { msg: 'clerk_webhook_malformed', type: event.type })
  return ignored()
}
