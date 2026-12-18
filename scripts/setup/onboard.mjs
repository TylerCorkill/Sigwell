#!/usr/bin/env node
// pnpm onboard: sets up a team member's laptop to run Sigwell locally with real Clerk sign-in.
// Idempotent: run it again after `git pull`, or any time something seems off.
// Never touches Cloudflare. Writes only git-ignored files and the local .wrangler/state.
//
// Flags: --email <addr>  your Clerk sign-in email (default: git config user.email)
//        --skip-install  don't run `pnpm install`
// Env:   PULSE_CLERK_SECRET_KEY  use this sk_test_ instead of 1Password or a prompt
//        PULSE_OP_CLERK_SK       1Password reference (default op://Sigwell/Clerk dev/secret key)
//        PULSE_YES=1             answer yes to every question
import { readFileSync } from 'node:fs'
import {
  DEFAULT_OP_CLERK_SK,
  bold,
  clerk,
  clerkKeysFor,
  confirm,
  devPublishableKey,
  fail,
  getSecret,
  hasCommand,
  info,
  ok,
  parseArgs,
  pemToOneLine,
  portFree,
  portHolders,
  prompt,
  read,
  repoPath,
  run,
  step,
  warn,
  writeEnvFile,
} from './lib.mjs'

const { flags } = parseArgs()
const PORTS = { 5173: 'dashboard', 8787: 'collector', 8788: 'query Worker' }

console.log(bold('Sigwell local setup'))

// 1. Tools ---------------------------------------------------------------------------------
step('1/7 Tools')
const nodeMajor = Number(process.versions.node.split('.')[0])
if (nodeMajor < 26)
  fail(
    `Node ${process.versions.node} is too old; Sigwell needs 26+. Run: nvm install 26 (or fnm use).`,
  )
ok(`node ${process.versions.node}`)
const pnpmV = read('pnpm', ['--version']).stdout?.trim()
if (!pnpmV) fail('pnpm is not installed. Run: corepack enable')
if (!pnpmV.startsWith('10.'))
  fail(
    `pnpm ${pnpmV} found; Sigwell needs 10.x. Run: corepack enable && corepack prepare pnpm@10 --activate`,
  )
ok(`pnpm ${pnpmV}`)
if (hasCommand('op')) ok('1Password CLI (op)')
else info('1Password CLI (op) not installed: you will be asked to paste the Clerk key instead.')
if (!hasCommand('gh')) warn('GitHub CLI (gh) not installed. Not needed to run locally.')
if (!flags['skip-install']) run('pnpm', ['install'], { mutates: false })

// 2. Ports ---------------------------------------------------------------------------------
step('2/7 Ports 5173, 8787, 8788')
for (const [port, what] of Object.entries(PORTS)) {
  if (await portFree(Number(port))) {
    ok(`${port} free (${what})`)
    continue
  }
  const holders = portHolders(port)
  const desc = holders.map((h) => `${h.command} (pid ${h.pid})`).join(', ') || 'unknown process'
  warn(`${port} is used by ${desc}. The ${what} needs it.`)
  if (holders.length && (await confirm(`Stop ${desc}?`, false))) {
    for (const h of holders) process.kill(Number(h.pid), 'SIGTERM')
    ok(`stopped ${desc}`)
  } else {
    info(
      'Leaving it. If it is an old Sigwell dev server that is fine; stop it before `pnpm dev:all`.',
    )
  }
}

// 3. Clerk keys ----------------------------------------------------------------------------
step('3/7 Clerk development keys')
const pk = devPublishableKey()
if (!pk || !pk.startsWith('pk_test_'))
  fail('No pk_test_ key under [vars] in apps/query/wrangler.toml. Ask the project owner.')
ok('publishable key from apps/query/wrangler.toml')
const sk = await getSecret({
  label: 'Clerk development secret key (sk_test_…)',
  envName: 'PULSE_CLERK_SECRET_KEY',
  opRef: process.env.PULSE_OP_CLERK_SK || DEFAULT_OP_CLERK_SK,
})
const pem = await clerkKeysFor(sk, pk)
ok('secret key works; JWT public key fetched from Clerk')

// 4. Env files -----------------------------------------------------------------------------
step('4/7 Local settings files (git-ignored)')
const report = (name, r) =>
  ok(`${name}${r.changed.length ? ` (set ${r.changed.join(', ')})` : ' (already set)'}`)
report(
  'apps/query/.dev.vars',
  writeEnvFile(
    repoPath('apps/query/.dev.vars'),
    repoPath('apps/query/.dev.vars.example'),
    { CLERK_PUBLISHABLE_KEY: pk, CLERK_SECRET_KEY: sk, CLERK_JWT_KEY: pemToOneLine(pem) },
    { keepFilled: false },
  ),
)
report(
  'apps/collector/.dev.vars',
  writeEnvFile(
    repoPath('apps/collector/.dev.vars'),
    repoPath('apps/collector/.dev.vars.example'),
    {},
  ),
)
report(
  'apps/dashboard/.env.local',
  writeEnvFile(
    repoPath('apps/dashboard/.env.local'),
    repoPath('apps/dashboard/.env.example'),
    {
      VITE_CLERK_PUBLISHABLE_KEY: pk,
      VITE_INGEST_HOST: 'http://localhost:8787',
      VITE_API_PROXY_TARGET: 'http://localhost:8788',
    },
    { keepFilled: false },
  ),
)

// 5. Your Clerk user -----------------------------------------------------------------------
step('5/7 Your Clerk user')
const gitEmail = read('git', ['config', 'user.email']).stdout?.trim() ?? ''
const email =
  flags.email || (await prompt('Email you sign in to Clerk with (GitHub or Google)', gitEmail))
if (!email) fail('An email is needed to find your Clerk user. Pass --email you@example.com')
let user
try {
  user = await clerk(sk).findUser(email)
} catch (e) {
  fail(e.message)
}
if (!user) {
  fail(
    `No Clerk user with the email ${email} on the development instance.\n` +
      `  Sign-up is restricted, so the project owner adds you: ask them to run\n` +
      `      pnpm team:invite ${email}\n` +
      `  then run pnpm onboard again. (Or pass --email with the address you sign in with.)`,
  )
}
ok(`${email} → ${user.id}`)

// 6. Local database ------------------------------------------------------------------------
step('6/7 Local database (.wrangler/state)')
run('pnpm', ['db:migrate:local'], { mutates: false })
run('bash', ['scripts/seed-local.sh'], {
  env: { SEED_OWNER_USER_ID: user.id },
  mutates: false,
  capture: true,
})
ok('project "Local dev" owned by you, write key wk_test_localdev00000000000000000')

// 7. Web SDK -------------------------------------------------------------------------------
step('7/7 Build the web SDK (served by the Members & keys page)')
run('pnpm', ['--filter', '@analytics/sdk-web', 'build'], { mutates: false, capture: true })
const size = readFileSync(repoPath('packages/sdk-web/dist/pulse.iife.js')).length
ok(`packages/sdk-web/dist built (${Math.round(size / 1024)} KB script)`)

console.log(`
${bold('Done.')} Start everything with:

    pnpm dev:all

then open http://localhost:5173 and sign in as ${email}.
Send test events:  pnpm dev:events
Check your setup:  pnpm onboard:check
End-to-end tests:  pnpm onboard:e2e
`)
