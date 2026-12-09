// Prints a fresh Clerk session JWT for a user of the dev instance (the dashboard, T27, does not exist yet).
//   pnpm -s --filter @analytics/auth dev-token user_...
//   curl -H "Authorization: Bearer $(pnpm -s --filter @analytics/auth dev-token user_...)" http://localhost:8788/api/me
// Needs CLERK_SECRET_KEY (env var, else apps/query/.dev.vars). The user must have signed in once on the
// dev instance's hosted sign-in page so an active session exists. Tokens live ~60 s and carry no `azp`.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createClerkClient } from '@clerk/backend'

function devVar(name: string): string | undefined {
  if (process.env[name]) return process.env[name]
  try {
    const file = fileURLToPath(new URL('../../../apps/query/.dev.vars', import.meta.url))
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
      if (m && m[1] === name) return m[2].replace(/^(['"])(.*)\1$/, '$2') || undefined
    }
  } catch {
    // no .dev.vars
  }
  return undefined
}

const userId = process.argv[2]
if (!userId || !userId.startsWith('user_')) {
  console.error('usage: pnpm -s --filter @analytics/auth dev-token <user_...>')
  process.exit(2)
}
const secretKey = devVar('CLERK_SECRET_KEY')
if (!secretKey) {
  console.error('CLERK_SECRET_KEY is not set (env var or apps/query/.dev.vars)')
  process.exit(2)
}

const clerk = createClerkClient({ secretKey })
const { data: sessions } = await clerk.sessions.getSessionList({ userId, status: 'active' })
const latest = [...sessions].sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0]
if (!latest) {
  console.error(
    `no active session for ${userId}: sign in once on the dev instance's hosted sign-in page (Clerk dashboard > Account Portal)`,
  )
  process.exit(1)
}
const { jwt } = await clerk.sessions.getToken(latest.id)
process.stdout.write(`${jwt}\n`)
