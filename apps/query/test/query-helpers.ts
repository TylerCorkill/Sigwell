import { env } from 'cloudflare:workers'
import { exportSPKI, generateKeyPair, SignJWT } from 'jose'
import { Router } from '@analytics/http'
import { requireOrigin, type AuthState } from '@analytics/auth'
import { vi } from 'vitest'
import { registerQueryRoutes } from '../src/routes/register'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Body = any

export const APP_ORIGIN = 'http://localhost:5173'
export const PRJ_A = 'prj_01JAAAAAAAAAAAAAAAAAAAAAAA'
export const PRJ_B = 'prj_01JBBBBBBBBBBBBBBBBBBBBBBB'
export const NOW = 1796742244250

const pair = await generateKeyPair('RS256', { extractable: true })
const publicPem = await exportSPKI(pair.publicKey)

export async function makeToken(sub = 'user_test1'): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  return (
    new SignJWT({ sid: 'sess_1', iss: 'https://clerk.test', azp: APP_ORIGIN })
      // cat: the session-token category real Clerk tokens carry; @clerk/backend 3 rejects JWTs without it.
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', cat: 'cl_B7d4PD111AAA' })
      .setSubject(sub)
      .setIssuedAt(now - 5)
      .setNotBefore(now - 5)
      .setExpirationTime(now + 600)
      .sign(pair.privateKey)
  )
}

export type RollupRow = { day: string; event: string; country?: string; count: number }
export interface RollupCall {
  projectId: string
  q: { fromDay: string; toDay: string; events?: string[]; byCountry?: boolean }
}

export function fakeLiveDo(calls: RollupCall[], rows: RollupRow[] = [], fail = false) {
  return {
    idFromName: (name: string) => name as unknown as DurableObjectId,
    get: (id: DurableObjectId) => ({
      readRollupDay: async (q: RollupCall['q']) => {
        calls.push({ projectId: id as unknown as string, q })
        if (fail) throw new Error('do down')
        return rows
      },
    }),
  }
}

export function makeEnv(over: Record<string, unknown> = {}): Env {
  return {
    DB: env.DB,
    APP_ORIGIN,
    CLERK_SECRET_KEY: 'sk_test_dummy',
    CLERK_PUBLISHABLE_KEY: `pk_live_${btoa('clerk.test$')}`,
    CLERK_JWT_KEY: publicPem,
    CLERK_WEBHOOK_SECRET: 'x',
    CF_ACCOUNT_ID: 'acct',
    CF_AE_API_TOKEN: 'tok',
    AE_DATASET: 'pulse_events_test',
    ENVIRONMENT: 'dev',
    LIVE_DO: fakeLiveDo([]),
    ...over,
  } as unknown as Env
}

export function buildApp() {
  const app = new Router<Env, AuthState>()
  app.use(requireOrigin())
  registerQueryRoutes(app)
  return app
}

export const app = buildApp()

export async function call(
  path: string,
  init: RequestInit & { token?: string | null; origin?: string | null; json?: unknown } = {},
  testEnv: Env = makeEnv(),
): Promise<{ res: Response; body: Body }> {
  const headers = new Headers(init.headers)
  const token = init.token === undefined ? await makeToken() : init.token
  if (token) headers.set('Authorization', `Bearer ${token}`)
  const method = init.method ?? (init.json !== undefined ? 'POST' : 'GET')
  if (method !== 'GET' && init.origin !== null) headers.set('Origin', init.origin ?? APP_ORIGIN)
  const body = init.json !== undefined ? JSON.stringify(init.json) : init.body
  const waits: Promise<unknown>[] = []
  const res = await app.fetch(
    new Request(`https://app.test${path}`, { ...init, method, headers, body }),
    testEnv,
    { waitUntil: (p) => void waits.push(p) },
  )
  await Promise.all(waits)
  const text = await res.text()
  return { res, body: text ? JSON.parse(text) : null }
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

export interface AeMock {
  calls: { url: string; sql: string; auth: string | null }[]
}

/** Replaces global fetch for api.cloudflare.com. `reply` returns the Response (or throws). */
export function mockAe(reply: (n: number) => Response | Promise<Response>): AeMock {
  const mock: AeMock = { calls: [] }
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.startsWith('https://api.cloudflare.com/')) throw new Error(`unexpected fetch ${url}`)
    mock.calls.push({
      url,
      sql: String(init?.body),
      auth: new Headers(init?.headers).get('Authorization'),
    })
    return reply(mock.calls.length)
  })
  return mock
}

export const aeOk = (data: unknown[], rows = data.length) =>
  new Response(JSON.stringify({ meta: [], data, rows }), {
    headers: { 'Content-Type': 'application/json' },
  })
