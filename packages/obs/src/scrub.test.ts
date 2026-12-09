import type { Event } from '@sentry/core'
import { describe, expect, it } from 'vitest'
import { scrubBrowserEvent, scrubEvent } from './scrub'

const KEY = 'wk_live_abc123'

function ev(): Event {
  return {
    message: `bad ${KEY}`,
    user: { id: 'u', ip_address: '1.2.3.4' },
    request: {
      url: `https://x.test/a?k=${KEY}`,
      cookies: { s: '1' },
      data: { properties: { a: 1 } },
      query_string: 'k=1',
      env: { REMOTE_ADDR: '1.2.3.4' },
      headers: {
        Cookie: 'a=b',
        AUTHORIZATION: 'Bearer x',
        'Content-Type': 'application/json',
        'CF-Ray': 'abc',
        Origin: 'https://o.test',
        'content-length': '3',
        'x-forwarded-for': '1.2.3.4',
      },
    },
    exception: {
      values: [
        {
          value: `oops ${KEY}`,
          stacktrace: { frames: [{ function: 'f', vars: { token: 'secret' } }] },
        },
      ],
    },
    breadcrumbs: [
      { category: 'console', message: 'log' },
      { category: 'fetch', message: `to ${KEY}`, data: { url: `u?${KEY}` } },
      { category: 'ui.input', message: 'typed' },
    ],
    extra: { nested: { k: KEY }, list: [KEY] },
    contexts: { log: { batchKey: KEY } },
  }
}

describe('scrubEvent', () => {
  const out = scrubEvent(ev())!
  it('removes user, cookies, body, query string, env', () => {
    expect(out.user).toBeUndefined()
    expect(out.request).not.toHaveProperty('cookies')
    expect(out.request).not.toHaveProperty('data')
    expect(out.request).not.toHaveProperty('query_string')
    expect(out.request).not.toHaveProperty('env')
  })
  it('keeps only allowed headers, case-insensitively', () => {
    expect(Object.keys(out.request!.headers!).sort()).toEqual(
      ['CF-Ray', 'Content-Type', 'Origin', 'content-length'].sort(),
    )
  })
  it('deletes frame vars', () => {
    expect(out.exception!.values![0]!.stacktrace!.frames![0]).not.toHaveProperty('vars')
  })
  it('redacts keys everywhere', () => {
    expect(out.message).toBe('bad [key]')
    expect(out.exception!.values![0]!.value).toBe('oops [key]')
    expect(out.request!.url).toBe('https://x.test/a?k=[key]')
    expect(out.extra).toEqual({ nested: { k: '[key]' }, list: ['[key]'] })
    expect(out.contexts).toEqual({ log: { batchKey: '[key]' } })
    expect(out.breadcrumbs![0]!.message).toBe('to [key]')
    expect(out.breadcrumbs![0]!.data).toEqual({ url: 'u?[key]' })
  })
  it('drops console breadcrumbs but keeps ui.input', () => {
    expect(out.breadcrumbs!.map((b) => b.category)).toEqual(['fetch', 'ui.input'])
  })
  it('handles an empty event', () => {
    expect(scrubEvent({})).toEqual({})
  })
})

describe('scrubBrowserEvent', () => {
  it('also strips url query and ui.input breadcrumbs', () => {
    const out = scrubBrowserEvent(ev())!
    expect(out.request!.url).toBe('https://x.test/a')
    expect(out.breadcrumbs!.map((b) => b.category)).toEqual(['fetch'])
    expect(out.user).toBeUndefined()
  })
})
