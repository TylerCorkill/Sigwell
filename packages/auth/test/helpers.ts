import { env } from 'cloudflare:workers'
import { exportSPKI, generateKeyPair, SignJWT } from 'jose'
import { json, Router } from '@analytics/http'
import {
  handleClerkWebhook,
  projectFromArchivePath,
  projectFromParam,
  projectFromQuery,
  requireAuth,
  requireOrigin,
  requireRole,
  WEBHOOK_PATH,
  type AuthEnv,
  type AuthState,
  type WebhookEnv,
} from '../src'

export const APP_ORIGIN = 'http://localhost:5173'
export const WEBHOOK_SECRET_RAW = 'test-secret'
export const WEBHOOK_SECRET = `whsec_${btoa(WEBHOOK_SECRET_RAW)}`

// pk_live-shaped (base64 of "clerk.test$") so Clerk does not demand a dev-browser cookie
export const PUBLISHABLE_KEY = `pk_live_${btoa('clerk.test$')}`

export interface TestEnv extends Omit<AuthEnv, 'DB'>, Omit<WebhookEnv, 'DB'> {
  DB: D1Database
}

const pair = await generateKeyPair('RS256', { extractable: true })
const other = await generateKeyPair('RS256', { extractable: true })
export const publicPem = await exportSPKI(pair.publicKey)

export async function makeToken(
  opts: {
    sub?: string
    sid?: string
    azp?: string | null
    exp?: number
    wrongKey?: boolean
  } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const claims: Record<string, unknown> = { sid: opts.sid ?? 'sess_1', iss: 'https://clerk.test' }
  if (opts.azp !== null) claims.azp = opts.azp ?? APP_ORIGIN
  return (
    new SignJWT(claims)
      // cat: the session-token category real Clerk tokens carry; @clerk/backend 3 rejects JWTs without it.
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', cat: 'cl_B7d4PD111AAA' })
      .setSubject(opts.sub ?? 'user_test1')
      .setIssuedAt(now - 5)
      .setNotBefore(now - 5)
      .setExpirationTime(opts.exp ?? now + 60)
      .sign((opts.wrongKey ? other : pair).privateKey)
  )
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Body = any

export interface RevokeCall {
  projectId: string
  userId: string
}

export function fakeLiveDo(calls: RevokeCall[], fail = false) {
  return {
    idFromName: (name: string) => name as unknown as DurableObjectId,
    get: (id: DurableObjectId) => ({
      revoke: async (userId: string) => {
        calls.push({ projectId: id as unknown as string, userId })
        if (fail) throw new Error('no revoke yet')
        return { closed: 1 }
      },
    }),
  }
}

export function makeEnv(over: Partial<TestEnv> = {}): TestEnv {
  return {
    DB: env.DB,
    APP_ORIGIN,
    CLERK_SECRET_KEY: 'sk_test_dummy',
    CLERK_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
    CLERK_JWT_KEY: publicPem,
    CLERK_WEBHOOK_SECRET: WEBHOOK_SECRET,
    LIVE_DO: fakeLiveDo([]),
    ...over,
  }
}

export function buildApp() {
  const app = new Router<TestEnv, AuthState>()
  app.use(requireOrigin())
  app.get('/api/me', requireAuth(), (ctx) => json({ ok: true, userId: ctx.state.auth?.userId }))
  app.post('/api/echo', requireAuth(), (ctx) => json({ ok: true, userId: ctx.state.auth?.userId }))
  app.get(
    '/api/projects/:projectId/viewer',
    requireAuth(),
    requireRole('viewer', (_req, params) => projectFromParam(params)),
    (ctx) => json({ ok: true, ...ctx.state.project }),
  )
  app.post(
    '/api/projects/:projectId/owner',
    requireAuth(),
    requireRole('owner', (_req, params) => projectFromParam(params)),
    async (ctx) => {
      const body = (await ctx.request.json().catch(() => ({}))) as { projectId?: string }
      return json({ ok: true, ...ctx.state.project, bodyProject: body.projectId ?? null })
    },
  )
  app.get(
    '/api/query',
    requireAuth(),
    requireRole('viewer', (req) => projectFromQuery(req)),
    (ctx) => json({ ok: true, ...ctx.state.project }),
  )
  app.get(
    '/api/archive/*',
    requireAuth(),
    requireRole('viewer', (req) => projectFromArchivePath(new URL(req.url).pathname)),
    (ctx) => json({ ok: true, ...ctx.state.project }),
  )
  app.post(WEBHOOK_PATH, (ctx) =>
    handleClerkWebhook(ctx.request, ctx.env, ctx.exec as ExecutionContext),
  )
  return app
}

export async function call(
  app: ReturnType<typeof buildApp>,
  path: string,
  init: RequestInit & { token?: string; cookie?: string } = {},
  testEnv: TestEnv = makeEnv(),
): Promise<{ res: Response; body: Body; waits: Promise<unknown>[] }> {
  const headers = new Headers(init.headers)
  if (init.token) headers.set('Authorization', `Bearer ${init.token}`)
  if (init.cookie) headers.set('Cookie', init.cookie)
  const waits: Promise<unknown>[] = []
  const res = await app.fetch(
    new Request(`https://app.test${path}`, { ...init, headers }),
    testEnv,
    { waitUntil: (p) => void waits.push(p) },
  )
  await Promise.all(waits)
  const text = await res.text()
  return { res, body: text ? JSON.parse(text) : null, waits }
}

export async function signWebhook(
  body: string,
  opts: { id?: string; timestamp?: number; secret?: string } = {},
): Promise<Record<string, string>> {
  const id = opts.id ?? 'msg_1'
  const ts = String(opts.timestamp ?? Math.floor(Date.now() / 1000))
  const key = await crypto.subtle.importKey(
    'raw',
    Uint8Array.from(atob((opts.secret ?? WEBHOOK_SECRET).slice(6)), (c) => c.charCodeAt(0)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${ts}.${body}`))
  return {
    'svix-id': id,
    'svix-timestamp': ts,
    'svix-signature': `v1,${btoa(String.fromCharCode(...new Uint8Array(sig)))}`,
    'content-type': 'application/json',
  }
}

export async function resetDb() {
  for (const t of ['api_keys', 'members', 'projects', 'user_cache']) {
    await env.DB.prepare(`DELETE FROM ${t}`).run()
  }
}

export async function seedProject(
  id: string,
  members: Record<string, 'owner' | 'admin' | 'viewer'>,
) {
  await env.DB.prepare(
    'INSERT INTO projects (id, name, hmac_secret, created_by, created_at) VALUES (?, ?, ?, ?, ?)',
  )
    .bind(id, id, '0'.repeat(64), Object.keys(members)[0] ?? 'user_x', 1)
    .run()
  for (const [u, r] of Object.entries(members)) {
    await env.DB.prepare(
      'INSERT INTO members (project_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
    )
      .bind(id, u, r, 1)
      .run()
  }
}
