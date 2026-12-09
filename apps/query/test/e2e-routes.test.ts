// T32: the dev-only /api/__e2e/* routes exist only when ENVIRONMENT === 'dev'.
import { env, SELF } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { archive, r2Get, r2List } from '../src/dev/e2e-routes'

function call(
  handler: typeof r2List,
  url: string,
  environment: string,
  init: RequestInit = {},
): Promise<Response> {
  const e = { ...env, ENVIRONMENT: environment } as unknown as Env
  return Promise.resolve(
    handler({
      request: new Request(url, init),
      env: e,
      exec: { waitUntil() {} },
      url: new URL(url),
      params: {},
      requestId: 'req_test',
      state: {},
    }),
  )
}

describe('dev-only e2e routes', () => {
  for (const environment of ['preview', 'production', '', 'DEV', 'development']) {
    it(`answer 404 when ENVIRONMENT is ${JSON.stringify(environment)}`, async () => {
      const list = await call(r2List, 'https://x/api/__e2e/r2/list?prefix=a/', environment)
      expect(list.status).toBe(404)
      expect(await list.json()).toEqual({ error: 'not_found' })
      expect((await call(r2Get, 'https://x/api/__e2e/r2/get?key=a', environment)).status).toBe(404)
      const post = await call(archive, 'https://x/api/__e2e/archive', environment, {
        method: 'POST',
        body: JSON.stringify({ projectId: 'prj_x', day: '2026-01-01', events: 1 }),
      })
      expect(post.status).toBe(404)
    })
  }

  it('is mounted in the Worker (dev env answers, no auth needed)', async () => {
    expect(env.ENVIRONMENT).toBe('dev')
    const res = await SELF.fetch('https://app.example.com/api/__e2e/r2/list?prefix=nothing/')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ keys: [] })
  })

  it('lists and reads R2 objects in dev', async () => {
    await env.EVENTS_BUCKET.put('e2e-test/a.bin', new Uint8Array([1, 2, 3]))
    const list = await call(r2List, 'https://x/api/__e2e/r2/list?prefix=e2e-test/', 'dev')
    expect(list.status).toBe(200)
    expect(await list.json()).toEqual({ keys: ['e2e-test/a.bin'] })
    const get = await call(r2Get, 'https://x/api/__e2e/r2/get?key=e2e-test/a.bin', 'dev')
    expect(get.status).toBe(200)
    expect(get.headers.get('content-type')).toBe('application/octet-stream')
    expect([...new Uint8Array(await get.arrayBuffer())]).toEqual([1, 2, 3])
    expect((await call(r2Get, 'https://x/api/__e2e/r2/get?key=missing', 'dev')).status).toBe(404)
  })

  it('archive route seeds a day and runs the alarm until done (dev)', async () => {
    const res = await call(archive, 'https://x/api/__e2e/archive', 'dev', {
      method: 'POST',
      body: JSON.stringify({ projectId: 'prj_e2eroute', day: '2026-01-01', events: 40 }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      seed: { batches: number; events: number }
      runs: { done: boolean; events: number }[]
    }
    expect(body.seed).toEqual({ batches: 2, events: 40 })
    expect(body.runs.at(-1)?.done).toBe(true)
    expect(body.runs.reduce((a, r) => a + r.events, 0)).toBe(40)
  })
})
