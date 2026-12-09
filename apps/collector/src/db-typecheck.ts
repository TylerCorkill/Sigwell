// Type-only check (T07): createDb accepts this app's wrangler-generated Env['DB'].
import { createDb } from '@analytics/db'

export const _dbTypecheck = (e: Env) => createDb(e.DB)
