#!/usr/bin/env node
// pnpm infra:cloudflare: one-time Cloudflare setup (docs/11-setup-guide.md Part 4). Owner only.
// Creates the buckets, databases and Pages project (scripts/cf-bootstrap.sh), then fills the
// T03 placeholders in both wrangler.toml files and the SDK's default host. Safe to rerun.
// Flags: --domain <domain>  --dry-run (print what it would do; still reads from Cloudflare)
import { readFileSync } from 'node:fs'
import {
  bold,
  checklist,
  fail,
  info,
  isDryRun,
  loadSettings,
  ok,
  parseArgs,
  patchWrangler,
  pause,
  prompt,
  read,
  readText,
  repoPath,
  run,
  saveSettings,
  setDryRun,
  step,
  warn,
  writeText,
} from './lib.mjs'

const { flags } = parseArgs()
setDryRun(flags['dry-run'])
const W = ['exec', 'wrangler']

console.log(bold(`Sigwell Cloudflare setup${isDryRun() ? ' (dry run)' : ''}`))
checklist('Before this script (in the Cloudflare dashboard):', [
  'Create a Cloudflare account on the Free plan. Do not add a payment method.',
  'Add a site for your domain (Free plan) and change the nameservers at your registrar.',
  'Wait until the zone shows Active.',
  'Log in here: pnpm exec wrangler login',
])
await pause()

step('1/5 Cloudflare login')
const who = read('pnpm', [...W, 'whoami', '--json'])
if (who.status !== 0)
  fail('Not logged in to Cloudflare. Run: pnpm exec wrangler login   then run this again.')
let accounts = []
try {
  const j = JSON.parse(who.stdout)
  accounts = j.accounts ?? []
  ok(`logged in as ${j.email ?? 'unknown'}`)
} catch {
  fail('Could not read `wrangler whoami --json`.')
}
const settings = loadSettings()
let accountId = settings.accountId
if (!accountId) {
  if (accounts.length === 1) accountId = accounts[0].id
  else {
    accounts.forEach((a, i) => info(`${i + 1}. ${a.name} (${a.id})`))
    const pick = Number(await prompt('Which account?', '1'))
    accountId = accounts[pick - 1]?.id
  }
}
if (!/^[0-9a-f]{32}$/.test(accountId ?? '')) fail('No Cloudflare account id.')
ok(`account ${accountId}`)

const domain = flags.domain || settings.domain || (await prompt('Your domain (e.g. pulse.dev)'))
if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain ?? '')) fail(`"${domain}" is not a domain.`)
saveSettings({ accountId, domain })
ok(`domain ${domain}, saved to .sigwell-setup.json`)

step('2/5 Buckets, databases, lifecycle rules, Pages project (scripts/cf-bootstrap.sh)')
run('bash', ['scripts/cf-bootstrap.sh'], { env: { CLOUDFLARE_ACCOUNT_ID: accountId } })

step('3/5 D1 database ids')
const list = read('pnpm', [...W, 'd1', 'list', '--json'], {
  env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: accountId },
})
let dbs = []
try {
  dbs = JSON.parse(list.stdout)
} catch {
  fail('Could not read `wrangler d1 list --json`.')
}
const id = (name) => dbs.find((d) => d.name === name)?.uuid
const d1 = { preview: id('pulse-meta-preview'), production: id('pulse-meta') }
if (!d1.preview || !d1.production) {
  if (isDryRun()) warn('databases not created yet (dry run)')
  else fail('pulse-meta-preview or pulse-meta was not found after cf-bootstrap.sh.')
}
saveSettings({ d1 })
ok(`preview ${d1.preview ?? '-'}, production ${d1.production ?? '-'}`)

step('4/5 Fill the placeholders in the config')
for (const file of [
  'apps/collector/wrangler.toml',
  'apps/query/wrangler.toml',
  'packages/sdk-web/src/config.ts',
]) {
  const p = repoPath(file)
  const changed = writeText(p, patchWrangler(readFileSync(p, 'utf8'), { domain, accountId, d1 }))
  ok(`${file}${changed ? ' updated' : ' already done'}`)
}
run('pnpm', ['--filter', '@analytics/collector', 'cf-typegen'])
run('pnpm', ['--filter', '@analytics/query', 'cf-typegen'])

step('5/5 Checks')
const left = [
  'apps/collector/wrangler.toml',
  'apps/query/wrangler.toml',
  'packages/sdk-web/src/config.ts',
].filter((f) => readText(repoPath(f)).includes('example.com'))
if (left.length && !isDryRun()) fail(`example.com is still in ${left.join(', ')}`)
ok('no example.com left')
const lc = read('pnpm', [...W, 'r2', 'bucket', 'lifecycle', 'list', 'pulse-events'], {
  env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: accountId },
})
info(lc.stdout?.trim().split('\n').slice(-6).join('\n   ') || '(no lifecycle output)')
run('pnpm', ['turbo', 'run', 'typecheck'], { mutates: false })

console.log(`
${bold('Done.')} Review and commit the config:

    git diff
    git commit -am "Fill Cloudflare ids and domain (T03)"

Next: pnpm infra:github  (GitHub secrets, then the first deploy)
`)
