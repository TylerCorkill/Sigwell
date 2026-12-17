import { SELF } from 'cloudflare:test'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// T08: every collector request except /v1/batch (which logs its own line) gets one structured line.
let logs: Record<string, unknown>[] = []
beforeEach(() => {
  logs = []
  vi.restoreAllMocks()
  for (const m of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, m).mockImplementation((s: unknown) => {
      try {
        logs.push(JSON.parse(String(s)) as Record<string, unknown>)
      } catch {
        // not one of ours
      }
    })
  }
})

const requestLines = () => logs.filter((l) => l.msg === 'request' || l.message === 'request')

describe('collector request log', () => {
  it('writes one line for /healthz with service, env, requestId, route, status', async () => {
    const res = await SELF.fetch('https://ingest.example.com/healthz')
    expect(res.status).toBe(200)
    const lines = requestLines()
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({
      service: 'collector',
      env: 'dev',
      requestId: res.headers.get('x-request-id'),
      route: '/healthz',
      method: 'GET',
      status: 200,
    })
    expect(typeof lines[0]!.durationMs).toBe('number')
  })

  it('logs unknown routes with their 404', async () => {
    await SELF.fetch('https://ingest.example.com/nope')
    expect(requestLines()).toMatchObject([{ route: '/nope', status: 404 }])
  })

  it('does not add a second line for /v1/batch', async () => {
    await SELF.fetch('https://ingest.example.com/v1/batch', { method: 'POST', body: '{}' })
    expect(requestLines()).toHaveLength(0)
  })
})
