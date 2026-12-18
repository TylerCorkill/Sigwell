#!/usr/bin/env node
// pnpm infra:github: GitHub Actions secrets and variables (guide Parts 7 and 10). Owner only.
// Run after pnpm infra:cloudflare. Secrets go to `gh secret set` on stdin; nothing is stored.
// CLOUDFLARE_ACCOUNT_ID is set last: it turns the deploy jobs on.
// Flags: --e2e       also set the end-to-end job's secrets and E2E_ENABLED=true (Part 10)
//        --dry-run   print the gh commands only
// Env:   PULSE_SECRET_<NAME> supplies a value without a prompt.
import {
  DEFAULT_OP_CLERK_SK,
  E2E_TEST_EMAIL,
  bold,
  checklist,
  clerk,
  confirm,
  devPublishableKey,
  fail,
  getSecret,
  hasCommand,
  isDryRun,
  loadSettings,
  ok,
  parseArgs,
  pagesSubdomain,
  pause,
  prompt,
  read,
  readText,
  repoPath,
  run,
  saveSettings,
  seedWriteKey,
  setDryRun,
  step,
  warn,
} from './lib.mjs'

const { flags } = parseArgs()
setDryRun(flags['dry-run'])
if (!hasCommand('gh')) fail('Install the GitHub CLI (gh) and run gh auth login first.')
if (read('gh', ['auth', 'status']).status !== 0 && !isDryRun()) fail('Run gh auth login first.')

const { domain, accountId } = loadSettings()
if (!domain || !accountId)
  fail('Run pnpm infra:cloudflare first (it saves the domain and account id).')
const pk = devPublishableKey()

const variable = (name, value) => run('gh', ['variable', 'set', name, '--body', value])
const secret = (name, value) => run('gh', ['secret', 'set', name], { input: value })

console.log(bold(`Sigwell GitHub setup${isDryRun() ? ' (dry run)' : ''}`))

step('1/4 Variables')
variable('PUBLIC_DOMAIN', domain)
variable('PREVIEW_VITE_CLERK_PUBLISHABLE_KEY', pk)
variable('PREVIEW_ACCESS_ENABLED', 'false')
ok('PUBLIC_DOMAIN, PREVIEW_VITE_CLERK_PUBLISHABLE_KEY, PREVIEW_ACCESS_ENABLED')

step('2/4 Secrets')
checklist(
  'Create the deploy token (Cloudflare → My Profile → API Tokens → Custom token) named pulse-ci-deploy:',
  [
    'Account: Workers Scripts Edit, D1 Edit, Cloudflare Pages Edit, Account Settings Read',
    `Zone (${domain} only): Workers Routes Edit, DNS Read`,
    'User: User Details Read',
  ],
)
await pause()
secret(
  'CLOUDFLARE_API_TOKEN',
  await getSecret({
    label: 'CLOUDFLARE_API_TOKEN (pulse-ci-deploy)',
    envName: 'PULSE_SECRET_CLOUDFLARE_API_TOKEN',
  }),
)
ok('CLOUDFLARE_API_TOKEN')

if (await confirm('Set up Sentry for the dashboard and source maps now?', false)) {
  const dsn = await getSecret({
    label: 'sigwell-dashboard DSN',
    envName: 'PULSE_SECRET_DASHBOARD_DSN',
    required: false,
  })
  if (dsn) {
    variable('PREVIEW_VITE_SENTRY_DSN', dsn)
    variable('PROD_VITE_SENTRY_DSN', dsn)
  }
  const org = await prompt('Sentry organization slug')
  if (org) variable('SENTRY_ORG', org)
  const tok = await getSecret({
    label: 'SENTRY_AUTH_TOKEN (sigwell-ci org token)',
    envName: 'PULSE_SECRET_SENTRY_AUTH_TOKEN',
    required: false,
  })
  if (tok) secret('SENTRY_AUTH_TOKEN', tok)
  ok('Sentry settings')
}

if (flags.e2e) {
  step('3/4 End-to-end job (Part 10)')
  const sk = await getSecret({
    label: 'Clerk development secret key (sk_test_…)',
    envName: 'PULSE_SECRET_CLERK_SECRET_KEY',
    opRef: process.env.PULSE_OP_CLERK_SK || DEFAULT_OP_CLERK_SK,
  })
  const api = clerk(sk)
  const user = isDryRun() ? { id: 'user_(looked up)' } : await api.findUser(E2E_TEST_EMAIL)
  if (!user) fail(`No ${E2E_TEST_EMAIL} user yet: run pnpm onboard:e2e first.`)
  const pem = isDryRun() ? '(fetched from Clerk)' : (await api.jwtPem()).pem
  secret(
    'E2E_WRITE_KEY',
    seedWriteKey(
      readText(repoPath('tests/e2e/setup/seed-dev.sql')),
      'prj_E2E00000000000000000000A',
    ),
  )
  secret('E2E_CLERK_USER_ID', user.id)
  secret('CLERK_PUBLISHABLE_KEY', pk)
  secret('CLERK_SECRET_KEY', sk)
  secret('CLERK_JWT_KEY', pem)
  variable('E2E_ENABLED', 'true')
  ok('E2E_WRITE_KEY, E2E_CLERK_USER_ID, CLERK_* and E2E_ENABLED set')
} else step('3/4 End-to-end job: skipped (rerun with --e2e once preview works)')

step('4/4 Turn on deploys')
if (
  await confirm(`Set CLOUDFLARE_ACCOUNT_ID now? The next push to main deploys to production.`, true)
) {
  variable('CLOUDFLARE_ACCOUNT_ID', accountId)
  ok('deploy jobs enabled')
}

// The Pages project's own host; Cloudflare may have added a suffix (pulse-dashboard-9bi.pages.dev).
const list = read('pnpm', ['exec', 'wrangler', 'pages', 'project', 'list', '--json'], {
  env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: accountId },
})
const pagesHost = pagesSubdomain(list.stdout) || '<project>.pages.dev'
if (pagesHost.startsWith('<'))
  warn('Could not read the Pages project host; see its Custom domains page.')
else saveSettings({ pagesHost })

checklist(
  'After the first deploy (Cloudflare → Workers & Pages → pulse-dashboard → Custom domains):',
  [
    `Add app.${domain}.`,
    `Add app-preview.${domain}. Point its DNS CNAME at ${pagesHost} (proxied); once it shows Active, change the target to preview.${pagesHost} so it serves the preview branch.`,
    'Run: pnpm infra:secrets preview',
    `Check: PUBLIC_DOMAIN=${domain} bash scripts/smoke.sh preview`,
  ],
)
console.log(`\n${bold('Done.')}`)
