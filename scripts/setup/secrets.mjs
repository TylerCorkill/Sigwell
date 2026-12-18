#!/usr/bin/env node
// pnpm infra:secrets <preview|production>: sets the Worker secrets (guide Parts 5, 6, 8, 9).
// Owner only. Secrets are read with hidden input (or 1Password for the Clerk dev key) and piped
// to `wrangler secret bulk` on stdin. Nothing is written to disk or printed.
// Env:   PULSE_SECRET_<NAME> supplies a value without a prompt (scripted runs).
// Flags: --only NAME[,NAME]  set just these (e.g. --only CLERK_WEBHOOK_SECRET after Part 8)
//        --dry-run           print the commands and the secret names only
import {
  DEFAULT_OP_CLERK_SK,
  bold,
  checklist,
  clerk,
  fail,
  getSecret,
  info,
  isDryRun,
  loadSettings,
  ok,
  parseArgs,
  pause,
  run,
  setDryRun,
  step,
  warn,
} from './lib.mjs'

const { flags, positional } = parseArgs()
setDryRun(flags['dry-run'])
const env = positional[0]
if (!['preview', 'production'].includes(env))
  fail('Usage: pnpm infra:secrets <preview|production> [--only NAME] [--dry-run]')
const only = flags.only ? String(flags.only).split(',') : null
const want = (name) => !only || only.includes(name)
const prod = env === 'production'
const { accountId } = loadSettings()

console.log(bold(`Sigwell Worker secrets: ${env}${isDryRun() ? ' (dry run)' : ''}`))
if (!only) {
  checklist(
    'Have these ready (Cloudflare → My Profile → API Tokens → Create Token → Custom token):',
    [
      'pulse-ae-read: Account → Account Analytics → Read. Used by the query Worker for Analytics Engine.',
      prod
        ? 'Clerk PRODUCTION secret key (sk_live_…) and its webhook signing secret (guide Part 9).'
        : 'Clerk DEVELOPMENT secret key (sk_test_…): read from 1Password if op is signed in.',
      'Optional: the Sentry sigwell-workers DSN, the Clerk webhook signing secret (after Part 8).',
    ],
  )
  await pause('Press Enter to start (empty answers skip optional secrets)')
}

const query = {}
const collector = {}

step('Query Worker')
if (want('CF_AE_API_TOKEN'))
  query.CF_AE_API_TOKEN = await getSecret({
    label: 'CF_AE_API_TOKEN (pulse-ae-read)',
    envName: 'PULSE_SECRET_CF_AE_API_TOKEN',
  })
if (want('CLERK_SECRET_KEY') || want('CLERK_JWT_KEY')) {
  const sk = await getSecret({
    label: `CLERK_SECRET_KEY (${prod ? 'sk_live_' : 'sk_test_'}…)`,
    envName: 'PULSE_SECRET_CLERK_SECRET_KEY',
    opRef: prod ? undefined : process.env.PULSE_OP_CLERK_SK || DEFAULT_OP_CLERK_SK,
  })
  if (!sk.startsWith(prod ? 'sk_live_' : 'sk_test_'))
    fail(`${env} needs a ${prod ? 'sk_live_' : 'sk_test_'} key.`)
  if (want('CLERK_SECRET_KEY')) query.CLERK_SECRET_KEY = sk
  if (want('CLERK_JWT_KEY')) {
    if (isDryRun()) query.CLERK_JWT_KEY = '(fetched from Clerk)'
    else {
      const { pem } = await clerk(sk)
        .jwtPem()
        .catch((e) => fail(`Clerk rejected the key: ${e.message}`))
      query.CLERK_JWT_KEY = pem
      ok('CLERK_JWT_KEY fetched from Clerk')
    }
  }
}
if (want('CLERK_WEBHOOK_SECRET')) {
  const v = await getSecret({
    label: 'CLERK_WEBHOOK_SECRET (whsec_…)',
    envName: 'PULSE_SECRET_CLERK_WEBHOOK_SECRET',
    required: false,
  })
  if (v) query.CLERK_WEBHOOK_SECRET = v
}
let dsn = ''
if (want('SENTRY_DSN')) {
  dsn = await getSecret({
    label: 'SENTRY_DSN (sigwell-workers)',
    envName: 'PULSE_SECRET_SENTRY_DSN',
    required: false,
  })
  if (dsn) query.SENTRY_DSN = collector.SENTRY_DSN = dsn
}
if (!prod && want('SENTRY_DEBUG_TOKEN')) {
  const v = await getSecret({
    label: 'SENTRY_DEBUG_TOKEN (preview debug endpoint)',
    envName: 'PULSE_SECRET_SENTRY_DEBUG_TOKEN',
    required: false,
  })
  if (v) query.SENTRY_DEBUG_TOKEN = collector.SENTRY_DEBUG_TOKEN = v
}

const push = (app, secrets) => {
  const names = Object.keys(secrets)
  if (!names.length) return info(`${app}: nothing to set`)
  info(`${app}: ${names.join(', ')}`)
  const r = run(
    'pnpm',
    ['exec', 'wrangler', 'secret', 'bulk', '--env', env, '-c', `apps/${app}/wrangler.toml`],
    {
      input: JSON.stringify(secrets),
      allowFail: true,
      env: accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {},
    },
  )
  if (r.status !== 0) {
    warn(
      `wrangler could not set the ${app} secrets. If it says the Worker does not exist, deploy first`,
    )
    warn('(pnpm infra:github, then push to main or open a PR), and run this again.')
    process.exit(1)
  }
  ok(`${app} secrets set`)
}

step('Set')
push('query', query)
push('collector', collector)
console.log(`\n${bold('Done.')}`)
