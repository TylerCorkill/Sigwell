/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { vi } from 'vitest'
import { Analytics, type AnalyticsOptions } from '../src/index'

const specDir = join(process.cwd(), '..', 'spec') // vitest runs from the package dir
export const specFile = (p: string): string => readFileSync(join(specDir, p), 'utf8')

let n = 0
/** A fresh valid write key per test, so every test gets its own IndexedDB database. */
export const newKey = (): string => 'wk_test_' + String(++n).padStart(20, '0')

export interface Sent {
  url: string
  init: RequestInit
  body: {
    sentAt: string
    attempt: number
    context: Record<string, unknown>
    batch: Array<Record<string, any>>
  }
}

/** Real macrotask ticks (setImmediate is not faked), enough for IndexedDB + promise chains. */
export async function tick(n = 25): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r))
}

/** Advance fake time and let IndexedDB / promises settle. */
export async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await tick()
}

export type Responder = (call: number, sent: Sent) => Response | Promise<Response> | Error

export const ok = (extra: object = {}): Response =>
  new Response(
    JSON.stringify({ ok: true, accepted: 1, duplicate: false, rejected: [], ...extra }),
    {
      status: 200,
    },
  )

/** Response built from packages/spec/examples/responses/<name>.json. */
export function example(name: string): Response {
  const { status, headers, body } = JSON.parse(specFile(`examples/responses/${name}.json`))
  return new Response(JSON.stringify(body), { status, headers })
}

export function mockFetch(responder: Responder = () => ok()) {
  const sent: Sent[] = []
  let inFlight = 0
  let maxInFlight = 0
  const fn = vi.fn(async (url: string, init: RequestInit) => {
    const call = sent.length
    const s: Sent = { url, init, body: JSON.parse(String(init.body)) }
    sent.push(s)
    inFlight++
    maxInFlight = Math.max(maxInFlight, inFlight)
    try {
      await Promise.resolve()
      const r = responder(call, s)
      if (r instanceof Error) throw r
      return await r
    } finally {
      inFlight--
    }
  })
  vi.stubGlobal('fetch', fn)
  return { fn, sent, maxInFlight: () => maxInFlight }
}

export const live: Analytics[] = []

export function boot(opts: Partial<AnalyticsOptions> = {}): Analytics {
  const a = Analytics.load({ writeKey: newKey(), host: 'https://ingest.test', ...opts })
  live.push(a)
  return a
}

export const ids = (s: Sent): string[] => s.body.batch.map((e) => e.messageId)
