import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createApi } from './client'
import { __resetHttpForTests, ApiError, setUnauthorizedHandler } from './http'

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers })

beforeEach(() => __resetHttpForTests())

describe('api client', () => {
  it('sends the Bearer token and unwraps the response', async () => {
    const fetchImpl = vi.fn(async () =>
      json(200, {
        ok: true,
        projects: [{ id: 'prj_a', name: 'Acme', role: 'owner', createdAt: 'x' }],
      }),
    )
    const api = createApi(async () => 'jwt123', fetchImpl as unknown as typeof fetch)
    const list = await api.listProjects()
    expect(list[0]!.id).toBe('prj_a')
    const [path, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(path).toBe('/api/projects')
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer jwt123')
    expect(init.credentials).toBe('same-origin')
  })

  it('POSTs JSON for createProject', async () => {
    const fetchImpl = vi.fn(async () => json(200, { project: { id: 'prj_n' } }))
    const api = createApi(async () => 't', fetchImpl as unknown as typeof fetch)
    await api.createProject('Acme')
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(init.method).toBe('POST')
    expect(init.body).toBe('{"name":"Acme"}')
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json')
  })

  it('throws ApiError from the error body and x-request-id', async () => {
    const fetchImpl = vi.fn(async () =>
      json(
        403,
        { ok: false, error: { code: 'forbidden', message: 'not a member' } },
        { 'x-request-id': 'req_1' },
      ),
    )
    const api = createApi(async () => 't', fetchImpl as unknown as typeof fetch)
    const e = (await api.getProject('prj_x').catch((x: unknown) => x)) as ApiError
    expect(e).toBeInstanceOf(ApiError)
    expect([e.status, e.code, e.message, e.requestId]).toEqual([
      403,
      'forbidden',
      'not a member',
      'req_1',
    ])
  })

  it('handles non-JSON error bodies and network failures', async () => {
    const api1 = createApi(
      async () => 't',
      (async () =>
        new Response('x', { status: 502, statusText: 'Bad Gateway' })) as unknown as typeof fetch,
    )
    const e1 = (await api1.listProjects().catch((x: unknown) => x)) as ApiError
    expect([e1.status, e1.code, e1.message]).toEqual([502, 'http_502', 'Bad Gateway'])
    const api2 = createApi(async () => 't', (async () => {
      throw new TypeError('fail')
    }) as unknown as typeof fetch)
    const e2 = (await api2.listProjects().catch((x: unknown) => x)) as ApiError
    expect([e2.status, e2.code, e2.message]).toEqual([0, 'network', 'Could not reach the server'])
  })

  it('a 401 triggers one sign-out even when several requests fail at once', async () => {
    const onUnauth = vi.fn()
    setUnauthorizedHandler(onUnauth)
    const api = createApi(async () => 't', (async () =>
      json(401, {
        ok: false,
        error: { code: 'unauthorized', message: 'no' },
      })) as unknown as typeof fetch)
    await Promise.allSettled([api.listProjects(), api.getProject('a'), api.eventNames('a')])
    expect(onUnauth).toHaveBeenCalledTimes(1)
  })
})
