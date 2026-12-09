// T32: generates a write key in T21's format (wk_live_ + 32 random base62 chars) and prints the
// plain value, its SHA-256 hex (api_keys.hash) and the 12-char prefix (api_keys.key_prefix).
//   pnpm --filter @analytics/e2e make-key        # run once per project (e2e, load)
// Write keys are public by design (display_key holds the plaintext), so the committed seed-dev.sql
// may contain them; keep them in the E2E_WRITE_KEY / LOAD_WRITE_KEY secrets too.
import { randomBase62, sha256Hex } from '@analytics/db'

const key = `wk_live_${randomBase62(32)}`
console.log(
  JSON.stringify({ key, hash: await sha256Hex(key), keyPrefix: key.slice(0, 12) }, null, 2),
)
