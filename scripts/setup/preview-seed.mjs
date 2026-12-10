#!/usr/bin/env node
// pnpm infra:preview-seed: adds the e2e and load test projects to the PREVIEW database
// (guide Part 8 step 2). Owner only. Asks before writing to the remote database.
// Flags: --dry-run
import { mkdirSync } from 'node:fs'
import {
  DEFAULT_OP_CLERK_SK,
  E2E_TEST_EMAIL,
  bold,
  clerk,
  confirm,
  fail,
  getSecret,
  isDryRun,
  loadSettings,
  ok,
  parseArgs,
  parseEnv,
  readText,
  repoPath,
  run,
  setDryRun,
  step,
  writeText,
} from './lib.mjs'

const { flags } = parseArgs()
setDryRun(flags['dry-run'])
const { accountId } = loadSettings()

console.log(bold(`Seed the preview database${isDryRun() ? ' (dry run)' : ''}`))

step('1/2 Clerk test user')
const stored = parseEnv(readText(repoPath('apps/query/.dev.vars'))).get('CLERK_SECRET_KEY')
const sk =
  process.env.PULSE_CLERK_SECRET_KEY ||
  (stored?.startsWith('sk_test_') ? stored : '') ||
  (await getSecret({
    label: 'Clerk development secret key (sk_test_…)',
    opRef: process.env.PULSE_OP_CLERK_SK || DEFAULT_OP_CLERK_SK,
  }))
const user = await clerk(sk)
  .findUser(E2E_TEST_EMAIL)
  .catch((e) => fail(e.message))
if (!user) fail(`No ${E2E_TEST_EMAIL} user: run pnpm onboard:e2e first.`)
ok(`${E2E_TEST_EMAIL} → ${user.id}`)

step('2/2 Apply tests/e2e/setup/seed-dev.sql to pulse-meta-preview (remote)')
mkdirSync(repoPath('.wrangler'), { recursive: true })
const sql = readText(repoPath('tests/e2e/setup/seed-dev.sql')).replaceAll(
  '__E2E_CLERK_USER_ID__',
  user.id,
)
writeText(repoPath('.wrangler/e2e-seed.sql'), sql)
if (
  !(await confirm(
    'Write the e2e and load projects to the REMOTE preview database? (INSERT OR IGNORE; safe to repeat)',
    false,
  ))
)
  fail('Stopped; nothing written.')
run(
  'pnpm',
  [
    'exec',
    'wrangler',
    'd1',
    'execute',
    'DB',
    '--remote',
    '--env',
    'preview',
    '-c',
    'apps/query/wrangler.toml',
    '--file',
    '.wrangler/e2e-seed.sql',
  ],
  { env: accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {} },
)
ok('seeded')
console.log(`\n${bold('Done.')}`)
