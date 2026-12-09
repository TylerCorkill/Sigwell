import { Kysely } from 'kysely'
import { D1Dialect } from 'kysely-d1'
import type { D1DialectConfig } from 'kysely-d1'
import type { Database } from './schema'

/**
 * Structural D1 type. Each app gets its own `D1Database` from `wrangler types`, while
 * kysely-d1 types its parameter with @cloudflare/workers-types; the two declarations can
 * drift between versions and fail to assign. This narrow interface accepts either.
 */
export interface D1Like {
  prepare(query: string): unknown
  batch(statements: unknown[]): Promise<unknown>
  exec(query: string): Promise<unknown>
}

/** Cheap to call per request (no connection pool); callers may cache it at module scope. */
export function createDb(d1: D1Like): Kysely<Database> {
  // The single cast lives here, for the reason given on D1Like.
  return new Kysely<Database>({
    dialect: new D1Dialect({ database: d1 as unknown as D1DialectConfig['database'] }),
  })
}
