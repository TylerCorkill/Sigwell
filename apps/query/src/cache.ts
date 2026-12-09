// Workers Cache API wrapper (T19 §5). Per data center; a failure here never fails a request.
import { canonicalJson, sha256hex } from './util'

export type CacheKind = 'query' | 'event-names'

const TTL_SEC = 60

export function queryCacheKey(projectId: string, q: unknown, nowMs: number): Promise<string> {
  return sha256hex(`${projectId}\n${canonicalJson(q)}\n${Math.floor(nowMs / 60000)}`)
}

export function eventNamesCacheKey(projectId: string, nowMs: number): Promise<string> {
  return sha256hex(`${projectId}\nevent-names\n${Math.floor(nowMs / 60000)}`)
}

const cacheUrl = (env: Pick<Env, 'APP_ORIGIN'>, kind: CacheKind, key: string) =>
  `${env.APP_ORIGIN}/__cache/${kind}/${key}`

const warn = (msg: string, err: unknown) =>
  console.warn(JSON.stringify({ level: 'warn', service: 'query', msg, error: String(err) }))

/** The stored JSON text, or null on a miss or when the cache throws (logged as `warn`). */
export async function cacheGet(
  env: Pick<Env, 'APP_ORIGIN'>,
  kind: CacheKind,
  key: string,
): Promise<string | null> {
  try {
    const hit = await caches.default.match(new Request(cacheUrl(env, kind, key)))
    return hit ? await hit.text() : null
  } catch (err) {
    warn('cache_match_failed', err)
    return null
  }
}

/** Stores a 200 body for 60 s. Never rejects. */
export function cachePut(
  env: Pick<Env, 'APP_ORIGIN'>,
  exec: { waitUntil(p: Promise<unknown>): void },
  kind: CacheKind,
  key: string,
  bodyJson: string,
): void {
  const put = async () => {
    try {
      await caches.default.put(
        new Request(cacheUrl(env, kind, key)),
        new Response(bodyJson, {
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': `max-age=${TTL_SEC}`,
          },
        }),
      )
    } catch (err) {
      warn('cache_put_failed', err)
    }
  }
  exec.waitUntil(put())
}
