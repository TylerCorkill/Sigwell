import { env } from 'cloudflare:workers'
import { Router } from '@analytics/http'
import { requireOrigin, type AuthState } from '@analytics/auth'
import {
  APP_ORIGIN,
  fakeLiveDo,
  makeEnv,
  makeToken,
  type RevokeCall,
} from '../../../packages/auth/test/helpers'
import { registerProjectRoutes } from '../src/routes/projects'

export { APP_ORIGIN, makeToken }
export type { RevokeCall }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Body = any

export function buildApp() {
  const app = new Router<Env, AuthState>()
  app.use(requireOrigin())
  registerProjectRoutes(app)
  return app
}

const app = buildApp()

export function appEnv(revokes: RevokeCall[] = [], failRevoke = false): Env {
  return {
    ...makeEnv({ LIVE_DO: fakeLiveDo(revokes, failRevoke) }),
    DB: env.DB,
  } as unknown as Env
}

export async function api(
  user: string | null,
  method: string,
  path: string,
  opts: { body?: unknown; raw?: string; origin?: string | null; env?: Env } = {},
): Promise<{ res: Response; body: Body; waits: Promise<unknown>[] }> {
  const headers = new Headers()
  if (user) headers.set('Authorization', `Bearer ${await makeToken({ sub: user })}`)
  if (opts.origin !== null && method !== 'GET') headers.set('Origin', opts.origin ?? APP_ORIGIN)
  const raw = opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body))
  if (raw !== undefined) headers.set('Content-Type', 'application/json')
  const waits: Promise<unknown>[] = []
  const res = await app.fetch(
    new Request(`https://app.test${path}`, { method, headers, body: raw }),
    opts.env ?? appEnv(),
    { waitUntil: (p) => void waits.push(p) },
  )
  await Promise.all(waits)
  const text = await res.text()
  return { res, body: text ? JSON.parse(text) : null, waits }
}

export async function resetDb() {
  for (const t of ['api_keys', 'members', 'projects', 'user_cache']) {
    await env.DB.prepare(`DELETE FROM ${t}`).run()
  }
}

export async function seedUser(userId: string, email: string | null, deleted = false) {
  await env.DB.prepare(
    'INSERT INTO user_cache (user_id, email, name, image, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(userId, email, email ? `Name ${userId}` : null, null, 1, deleted ? 2 : null)
    .run()
}

/** Creates a project through the API as `owner`; returns its id and default write key. */
export async function createProject(owner: string, name = 'Acme') {
  const { res, body } = await api(owner, 'POST', '/api/projects', { body: { name } })
  if (res.status !== 201) throw new Error(`create project failed: ${res.status}`)
  return { id: body.project.id as string, key: body.writeKey.key as string }
}

export async function addMember(projectId: string, userId: string, role: string, at = Date.now()) {
  await env.DB.prepare(
    'INSERT INTO members (project_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind(projectId, userId, role, at)
    .run()
}
