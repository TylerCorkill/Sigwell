import { env } from 'cloudflare:workers'
import { expect, it } from 'vitest'
import { sha256Hex } from '../src'

function statements(sql: string): string[] {
  return sql
    .replace(/__OWNER_USER_ID__/g, 'user_test_owner')
    .split('\n')
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
}

async function count(table: string): Promise<number> {
  const row = await env.DB.prepare(`select count(*) as n from ${table}`).first<{ n: number }>()
  return row!.n
}

it('seed is idempotent and its key hash matches the plaintext', async () => {
  const parts = statements(env.SEED_SQL)
  expect(parts).toHaveLength(3)
  for (let i = 0; i < 2; i++) {
    await env.DB.batch(parts.map((s) => env.DB.prepare(s)))
  }
  expect(await count('projects')).toBe(1)
  expect(await count('members')).toBe(1)
  expect(await count('api_keys')).toBe(1)
  const key = await env.DB.prepare('select hash, display_key, key_prefix from api_keys').first<{
    hash: string
    display_key: string
    key_prefix: string
  }>()
  expect(key!.hash).toBe(await sha256Hex('wk_test_localdev00000000000000000'))
  expect(key!.display_key.startsWith(key!.key_prefix)).toBe(true)
})
