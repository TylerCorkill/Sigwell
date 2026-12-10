import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_ORIGIN, buildApp, call, makeEnv, makeToken, resetDb, seedProject } from './helpers'

const app = buildApp()
const PRJ_A = 'prj_01JAAAAAAAAAAAAAAAAAAAAAAA'
const PRJ_B = 'prj_01JBBBBBBBBBBBBBBBBBBBBBBB'
const unauthorized = {
  ok: false,
  error: { code: 'unauthorized', message: 'sign in required', retryable: false },
}

beforeEach(resetDb)
afterEach(() => vi.restoreAllMocks())

describe('GET /api/me', () => {
  it('accepts a valid Bearer token and makes no network calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const { res, body } = await call(app, '/api/me', { token: await makeToken() })
    expect(res.status).toBe(200)
    expect(body).toEqual({ ok: true, userId: 'user_test1' })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('accepts the __session cookie (with an old __client_uat)', async () => {
    const t = await makeToken()
    const uat = Math.floor(Date.now() / 1000) - 3600
    const { res, body } = await call(app, '/api/me', {
      cookie: `__session=${t}; __client_uat=${uat}`,
    })
    expect(res.status).toBe(200)
    expect(body.userId).toBe('user_test1')
  })

  it('rejects a token without azp (@clerk/backend 3 requires it when authorizedParties is set)', async () => {
    const { res } = await call(app, '/api/me', { token: await makeToken({ azp: null }) })
    expect(res.status).toBe(401)
  })

  it.each([
    ['no token', async () => undefined],
    ['expired token', async () => makeToken({ exp: Math.floor(Date.now() / 1000) - 600 })],
    ['token signed with another key', async () => makeToken({ wrongKey: true })],
    ['azp not APP_ORIGIN', async () => makeToken({ azp: 'https://evil.example' })],
    ['pat_ token', async () => 'pat_abc123'],
    ['garbage token', async () => 'not.a.jwt'],
  ])('401 for %s', async (_name, mk) => {
    const { res, body } = await call(app, '/api/me', { token: await mk() })
    expect(res.status).toBe(401)
    expect(body).toEqual(unauthorized)
  })

  it('does not hand a pat_ token to Clerk', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const { res } = await call(app, '/api/me', { token: 'pat_abc' })
    expect(res.status).toBe(401)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('origin check', () => {
  it('403 origin_not_allowed for POST without Origin or with a foreign one', async () => {
    const token = await makeToken()
    for (const headers of [
      {} as Record<string, string>,
      { Origin: 'https://evil.example' },
      { Origin: `${APP_ORIGIN}/` },
    ]) {
      const { res, body } = await call(app, '/api/echo', { method: 'POST', token, headers })
      expect(res.status).toBe(403)
      expect(body.error.code).toBe('origin_not_allowed')
    }
  })

  it('passes with the configured Origin', async () => {
    const { res } = await call(app, '/api/echo', {
      method: 'POST',
      token: await makeToken(),
      headers: { Origin: APP_ORIGIN },
    })
    expect(res.status).toBe(200)
  })

  it('is checked before authentication', async () => {
    const { res, body } = await call(app, '/api/echo', { method: 'POST' })
    expect(res.status).toBe(403)
    expect(body.error.code).toBe('origin_not_allowed')
  })
})

describe('rate limit', () => {
  it('429 with Retry-After: 60 when the binding says over limit; key is user:<id>', async () => {
    const limit = vi.fn(async () => ({ success: false }))
    const { res, body } = await call(
      app,
      '/api/me',
      { token: await makeToken() },
      makeEnv({ API_RATE_LIMITER: { limit } }),
    )
    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('60')
    expect(body.error).toMatchObject({ code: 'rate_limited', retryable: true, retryAfterSec: 60 })
    expect(limit).toHaveBeenCalledWith({ key: 'user:user_test1' })
  })

  it('passes when under the limit', async () => {
    const { res } = await call(
      app,
      '/api/me',
      { token: await makeToken() },
      makeEnv({ API_RATE_LIMITER: { limit: async () => ({ success: true }) } }),
    )
    expect(res.status).toBe(200)
  })

  it('does not spend the limiter on unauthenticated requests', async () => {
    const limit = vi.fn(async () => ({ success: true }))
    await call(app, '/api/me', {}, makeEnv({ API_RATE_LIMITER: { limit } }))
    expect(limit).not.toHaveBeenCalled()
  })
})

describe('requireRole', () => {
  beforeEach(async () => {
    await seedProject(PRJ_A, { user_test1: 'viewer', user_boss: 'owner' })
    await seedProject(PRJ_B, { user_test1: 'owner' })
  })

  it('200 for viewer and owner, with { projectId, role } on the context', async () => {
    const v = await call(app, `/api/projects/${PRJ_A}/viewer`, { token: await makeToken() })
    expect(v.res.status).toBe(200)
    expect(v.body).toEqual({ ok: true, projectId: PRJ_A, role: 'viewer' })
    const o = await call(app, `/api/projects/${PRJ_A}/viewer`, {
      token: await makeToken({ sub: 'user_boss' }),
    })
    expect(o.body.role).toBe('owner')
  })

  it('403 forbidden for a non-member and for a project that does not exist', async () => {
    const token = await makeToken({ sub: 'user_stranger' })
    const real = await call(app, `/api/projects/${PRJ_A}/viewer`, { token })
    const ghost = await call(app, '/api/projects/prj_01JZZZZZZZZZZZZZZZZZZZZZZZ/viewer', { token })
    for (const r of [real, ghost]) {
      expect(r.res.status).toBe(403)
      expect(r.body.error).toMatchObject({ code: 'forbidden', retryable: false })
    }
    expect(real.body).toEqual(ghost.body)
  })

  it('403 for a soft-deleted project', async () => {
    await env_deleteProject(PRJ_B)
    const { res } = await call(app, `/api/projects/${PRJ_B}/viewer`, { token: await makeToken() })
    expect(res.status).toBe(403)
  })

  it('owner-only route: 403 for a viewer, 200 for an owner', async () => {
    const init = { method: 'POST', headers: { Origin: APP_ORIGIN } }
    const viewer = await call(app, `/api/projects/${PRJ_A}/owner`, {
      ...init,
      token: await makeToken(),
    })
    expect(viewer.res.status).toBe(403)
    const owner = await call(app, `/api/projects/${PRJ_A}/owner`, {
      ...init,
      token: await makeToken({ sub: 'user_boss' }),
    })
    expect(owner.res.status).toBe(200)
  })

  it('ignores a project id in the body: the URL project decides', async () => {
    // user_test1 is a viewer on A but owner on B
    const { res } = await call(app, `/api/projects/${PRJ_A}/owner`, {
      method: 'POST',
      headers: { Origin: APP_ORIGIN },
      body: JSON.stringify({ projectId: PRJ_B }),
      token: await makeToken(),
    })
    expect(res.status).toBe(403)
    const ok = await call(app, `/api/projects/${PRJ_B}/owner`, {
      method: 'POST',
      headers: { Origin: APP_ORIGIN },
      body: JSON.stringify({ projectId: PRJ_A }),
      token: await makeToken(),
    })
    expect(ok.body).toMatchObject({ projectId: PRJ_B, role: 'owner', bodyProject: PRJ_A })
  })

  it('reads the project from ?project= and from the archive path', async () => {
    const token = await makeToken()
    const q = await call(app, `/api/query?project=${PRJ_A}`, { token })
    expect(q.body.projectId).toBe(PRJ_A)
    const a = await call(app, `/api/archive/project_id=${PRJ_A}/date=2026-12-01/x.parquet`, {
      token,
    })
    expect(a.body.projectId).toBe(PRJ_A)
  })

  it.each([
    ['/api/query', 'missing'],
    ['/api/query?project=', 'empty'],
    ['/api/query?project=abc', 'bad prefix'],
    ['/api/query?project=prj_short', 'too short'],
    ['/api/query?project=prj_01JAAAAAAAAAAAAAAAAAAAAAAA%27%20OR%201', 'injection'],
    ['/api/archive/project_id=/x', 'empty archive'],
    ['/api/projects/prj_bad!!!!!!!!!!/viewer', 'bad param'],
  ])('400 invalid_project for %s (%s)', async (path) => {
    const { res, body } = await call(app, path, { token: await makeToken() })
    expect(res.status).toBe(400)
    expect(body.error).toMatchObject({ code: 'invalid_project', retryable: false })
  })

  it('removing a member takes effect on the next request (no cache)', async () => {
    const token = await makeToken()
    expect((await call(app, `/api/projects/${PRJ_A}/viewer`, { token })).res.status).toBe(200)
    const { env } = await import('cloudflare:workers')
    await env.DB.prepare('DELETE FROM members WHERE user_id = ?').bind('user_test1').run()
    expect((await call(app, `/api/projects/${PRJ_A}/viewer`, { token })).res.status).toBe(403)
  })
})

async function env_deleteProject(id: string) {
  const { env } = await import('cloudflare:workers')
  await env.DB.prepare('UPDATE projects SET deleted_at = 2 WHERE id = ?').bind(id).run()
}
