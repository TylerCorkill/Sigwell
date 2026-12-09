import { beforeEach, describe, expect, it, vi } from 'vitest'

const captureException = vi.fn()
vi.mock('@sentry/cloudflare', () => ({ captureException }))

const { createLogger } = await import('./logger')

type Spy = ReturnType<typeof vi.spyOn>

function lines(spy: Spy): Record<string, unknown>[] {
  return spy.mock.calls.map((c) => JSON.parse(String(c[0])))
}

describe('logger', () => {
  let log: Spy
  let warn: Spy
  let err: Spy
  beforeEach(() => {
    captureException.mockReset()
    log = vi.spyOn(console, 'log').mockImplementation(() => {})
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    err = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('emits one JSON line with base fields', () => {
    createLogger({ service: 'collector', env: 'preview', requestId: 'r1' }).info('hello', {
      status: 200,
      isNew: true,
    })
    const [l] = lines(log)
    expect(l).toMatchObject({
      level: 'info',
      msg: 'hello',
      service: 'collector',
      env: 'preview',
      requestId: 'r1',
      status: 200,
      isNew: true,
    })
    expect(typeof l!.ts).toBe('string')
  })

  it('drops unknown keys with one warn naming only the key', () => {
    const l = createLogger({ service: 'query', env: 'preview', requestId: 'r2' })
    l.info('x', { status: 1, userId: 'secret-user', ip: '1.2.3.4' } as never)
    expect(warn).toHaveBeenCalledTimes(1)
    const [w] = lines(warn)
    expect(w).toMatchObject({
      msg: 'dropped log fields',
      service: 'query',
      env: 'preview',
      requestId: 'r2',
      dropped: ['userId', 'ip'],
    })
    expect(JSON.stringify(w)).not.toContain('secret-user')
    expect(JSON.stringify(w)).not.toContain('1.2.3.4')
    const [main] = lines(log)
    expect(main).not.toHaveProperty('userId')
    expect(main).toHaveProperty('status', 1)
  })

  it('truncates long strings to 200 chars plus ellipsis', () => {
    createLogger({ service: 'query', env: 'preview' }).info('x', { route: 'a'.repeat(500) })
    expect(lines(log)[0]!.route).toBe('a'.repeat(200) + '…')
  })

  it('stringifies object values for allowed keys', () => {
    createLogger({ service: 'query', env: 'preview' }).info('x', { route: { a: 1 } } as never)
    expect(lines(log)[0]!.route).toBe('{"a":1}')
  })

  it('converts non-string msg', () => {
    createLogger({ service: 'query', env: 'preview' }).info(42 as never)
    expect(lines(log)[0]!.msg).toBe('42')
  })

  it('debug only in dev', () => {
    createLogger({ service: 'query', env: 'preview' }).debug('d')
    expect(log).not.toHaveBeenCalled()
    createLogger({ service: 'query', env: 'dev' }).debug('d')
    expect(log).toHaveBeenCalledTimes(1)
  })

  it('uses console.warn / console.error for those levels', () => {
    const l = createLogger({ service: 'query', env: 'dev' })
    l.warn('w')
    l.error('e')
    expect(lines(warn)[0]!.level).toBe('warn')
    expect(lines(err)[0]!.level).toBe('error')
  })

  it('child merges fields', () => {
    createLogger({ service: 'live-do', env: 'dev' })
      .child({ projectId: 'p1' })
      .info('x', { op: 'ingest' })
    expect(lines(log)[0]).toMatchObject({ projectId: 'p1', op: 'ingest' })
  })

  it('error() captures to Sentry with five tag keys as strings and all fields in contexts.log', () => {
    const e = new Error('boom')
    createLogger({ service: 'collector', env: 'preview', requestId: 'r3' }).error(
      'failed',
      {
        projectId: 'p1',
        route: '/v1/batch',
        errorCode: 'x',
        status: 500,
        bytes: 12,
        batchKey: 'b',
      },
      e,
    )
    expect(captureException).toHaveBeenCalledTimes(1)
    const [got, hint] = captureException.mock.calls[0]!
    expect(got).toBe(e)
    expect(hint.tags).toEqual({
      requestId: 'r3',
      projectId: 'p1',
      route: '/v1/batch',
      errorCode: 'x',
      status: '500',
    })
    expect(hint.contexts.log).toMatchObject({ bytes: 12, batchKey: 'b', status: 500 })
  })

  it('error() without err captures new Error(msg)', () => {
    createLogger({ service: 'query', env: 'dev' }).error('oops')
    const [got] = captureException.mock.calls[0]!
    expect(got).toBeInstanceOf(Error)
    expect((got as Error).message).toBe('oops')
  })
})
