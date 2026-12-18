#!/usr/bin/env node
// pnpm onboard:e2e: prepares the end-to-end tests (docs/11-setup-guide.md Part 3).
// Run `pnpm onboard` first. Finds or creates the Clerk test user, writes tests/e2e/.env and
// apps/dashboard/.env.e2e.local, and offers to install the Playwright browser.
import {
  DEFAULT_OP_CLERK_SK,
  E2E_TEST_EMAIL,
  bold,
  clerk,
  clerkKeysFor,
  confirm,
  devPublishableKey,
  fail,
  getSecret,
  ok,
  parseEnv,
  pemToOneLine,
  readText,
  repoPath,
  run,
  seedWriteKey,
  step,
  writeEnvFile,
} from './lib.mjs'

console.log(bold('Sigwell end-to-end test setup'))

step('1/4 Clerk keys')
const pk = devPublishableKey()
// Reuse the key `pnpm onboard` stored, so nobody is asked twice.
const stored = parseEnv(readText(repoPath('apps/query/.dev.vars'))).get('CLERK_SECRET_KEY')
const sk =
  process.env.PULSE_CLERK_SECRET_KEY ||
  (stored?.startsWith('sk_test_') ? stored : '') ||
  (await getSecret({
    label: 'Clerk development secret key (sk_test_…)',
    opRef: process.env.PULSE_OP_CLERK_SK || DEFAULT_OP_CLERK_SK,
  }))
const pem = await clerkKeysFor(sk, pk)
ok('keys work')

step(`2/4 Clerk test user ${E2E_TEST_EMAIL}`)
const api = clerk(sk)
let user = await api.findUser(E2E_TEST_EMAIL).catch((e) => fail(e.message))
if (user) ok(`exists: ${user.id}`)
else {
  user = await api
    .createUser(E2E_TEST_EMAIL)
    .catch((e) => fail(`Could not create the test user: ${e.message}`))
  ok(`created: ${user.id} (signs in with code 424242; no email is sent)`)
}

step('3/4 Settings files (git-ignored)')
const writeKey = seedWriteKey(
  readText(repoPath('tests/e2e/setup/seed-dev.sql')),
  'prj_E2E00000000000000000000A',
)
if (!writeKey) fail('Could not read the e2e write key from tests/e2e/setup/seed-dev.sql')
const e2e = writeEnvFile(
  repoPath('tests/e2e/.env'),
  repoPath('tests/e2e/.env.example'),
  {
    E2E_WRITE_KEY: writeKey,
    E2E_CLERK_USER_ID: user.id,
    CLERK_PUBLISHABLE_KEY: pk,
    CLERK_SECRET_KEY: sk,
    CLERK_JWT_KEY: pemToOneLine(pem),
  },
  { keepFilled: false },
)
ok(`tests/e2e/.env${e2e.changed.length ? ` (set ${e2e.changed.join(', ')})` : ' (already set)'}`)
const dash = writeEnvFile(
  repoPath('apps/dashboard/.env.e2e.local'),
  '',
  { CLERK_PUBLISHABLE_KEY: pk, VITE_CLERK_PUBLISHABLE_KEY: pk, CLERK_SECRET_KEY: sk },
  { keepFilled: false },
)
ok(
  `apps/dashboard/.env.e2e.local${dash.changed.length ? ` (set ${dash.changed.join(', ')})` : ' (already set)'}`,
)

step('4/4 Playwright browser')
if (await confirm('Install Playwright Chromium now? (one-time download, about 150 MB)', true)) {
  run('pnpm', ['--filter', '@analytics/e2e', 'exec', 'playwright', 'install', 'chromium'], {
    mutates: false,
  })
  ok('Chromium installed')
} else {
  ok('skipped; install later with: pnpm --filter @analytics/e2e exec playwright install chromium')
}

console.log(`
${bold('Done.')} Run the tests (they start their own Workers; stop pnpm dev:all first):

    pnpm --filter @analytics/e2e test
    pnpm --filter @analytics/dashboard exec playwright test
`)
