#!/usr/bin/env node
// pnpm onboard:check: read-only health check of a local Sigwell setup. Changes nothing.
// Prints each problem with the command that fixes it. Exit code 1 if anything failed.
import { existsSync } from 'node:fs'
import {
  bold,
  clerk,
  devPublishableKey,
  dim,
  frontendKid,
  green,
  parseEnv,
  portFree,
  portHolders,
  read,
  readText,
  red,
  repoPath,
  yellow,
} from './lib.mjs'

let failures = 0
const pass = (msg) => console.log(`  ${green('✓')} ${msg}`)
const note = (msg) => console.log(`  ${yellow('!')} ${msg}`)
const bad = (msg, fix) => {
  failures++
  console.log(`  ${red('✗')} ${msg}\n      ${dim('fix:')} ${fix}`)
}
const section = (t) => console.log(`\n${bold(t)}`)

section('Tools')
const nodeMajor = Number(process.versions.node.split('.')[0])
if (nodeMajor >= 26) pass(`node ${process.versions.node}`)
else bad(`node ${process.versions.node} (needs 26+)`, 'nvm install 26 (or fnm use)')
const pnpmV = read('pnpm', ['--version']).stdout?.trim()
if (pnpmV?.startsWith('10.')) pass(`pnpm ${pnpmV}`)
else bad(`pnpm ${pnpmV || 'missing'} (needs 10.x)`, 'corepack enable')
if (existsSync(repoPath('node_modules/.modules.yaml'))) pass('dependencies installed')
else bad('dependencies not installed', 'pnpm install')

section('Settings files')
const pk = devPublishableKey()
if (pk?.startsWith('pk_test_')) pass('apps/query/wrangler.toml has the dev publishable key')
else
  bad(
    'no pk_test_ key under [vars] in apps/query/wrangler.toml',
    'git pull (the key is committed), or ask the project owner',
  )

const q = parseEnv(readText(repoPath('apps/query/.dev.vars')))
const d = parseEnv(readText(repoPath('apps/dashboard/.env.local')))
if (!q.size) bad('apps/query/.dev.vars is missing', 'pnpm onboard')
else {
  const sk = q.get('CLERK_SECRET_KEY') ?? ''
  const jwt = q.get('CLERK_JWT_KEY') ?? ''
  if (!sk.startsWith('sk_test_'))
    bad('CLERK_SECRET_KEY in apps/query/.dev.vars is not a sk_test_ key', 'pnpm onboard')
  else pass('CLERK_SECRET_KEY set')
  if (!jwt.startsWith('-----BEGIN PUBLIC KEY-----\\n') || !jwt.includes('-----END PUBLIC KEY-----'))
    bad('CLERK_JWT_KEY is missing or not on one line with \\n breaks', 'pnpm onboard')
  else pass('CLERK_JWT_KEY is a one-line PEM')
  if (q.get('CLERK_PUBLISHABLE_KEY') && q.get('CLERK_PUBLISHABLE_KEY') !== pk)
    bad('CLERK_PUBLISHABLE_KEY in apps/query/.dev.vars differs from wrangler.toml', 'pnpm onboard')
}
if (!existsSync(repoPath('apps/collector/.dev.vars')))
  bad('apps/collector/.dev.vars is missing', 'pnpm onboard')
else pass('apps/collector/.dev.vars exists')
if (!d.size) bad('apps/dashboard/.env.local is missing', 'pnpm onboard')
else if (d.get('VITE_CLERK_PUBLISHABLE_KEY') !== pk)
  bad(
    'VITE_CLERK_PUBLISHABLE_KEY in apps/dashboard/.env.local differs from the committed key',
    'pnpm onboard, then restart pnpm dev:all',
  )
else pass('apps/dashboard/.env.local matches')

section('Clerk')
const sk = q.get('CLERK_SECRET_KEY')
if (sk?.startsWith('sk_test_')) {
  try {
    const { kid } = await clerk(sk).jwtPem()
    pass('secret key accepted by Clerk')
    const fkid = await frontendKid(pk).catch(() => null)
    if (fkid === null) note('could not reach the Frontend API to compare instances')
    else if (fkid !== kid)
      bad(
        'secret key and publishable key come from different Clerk instances',
        'pnpm onboard with the right key',
      )
    else pass('secret and publishable key are the same instance')
  } catch (e) {
    bad(
      `Clerk rejected the secret key (${e.message})`,
      'pnpm onboard with a fresh key from 1Password or the project owner',
    )
  }
} else note('skipped (no secret key)')

section('Local database and SDK')
const st = repoPath('.wrangler/state/v3/d1')
if (!existsSync(st)) bad('local D1 not created', 'pnpm onboard (or pnpm db:migrate:local)')
else {
  const r = read('pnpm', [
    'exec',
    'wrangler',
    'd1',
    'execute',
    'DB',
    '--local',
    '-c',
    'apps/query/wrangler.toml',
    '--persist-to',
    '.wrangler/state',
    '--json',
    '--command',
    'SELECT count(*) AS n FROM projects',
  ])
  if (r.status !== 0) bad('local D1 has no projects table', 'pnpm db:migrate:local')
  else {
    const n = JSON.parse(r.stdout)?.[0]?.results?.[0]?.n ?? 0
    if (n > 0) pass(`local D1 migrated, ${n} project(s)`)
    else bad('local D1 has no projects', 'pnpm onboard (seeds the "Local dev" project)')
  }
}
if (existsSync(repoPath('packages/sdk-web/dist/pulse.iife.js'))) pass('web SDK built')
else bad('web SDK not built', 'pnpm --filter @analytics/sdk-web build')

section('Running servers')
const servers = [
  [8788, 'query Worker', 'http://localhost:8788/api/healthz'],
  [8787, 'collector', 'http://localhost:8787/healthz'],
  [5173, 'dashboard', 'http://localhost:5173/'],
]
for (const [port, name, url] of servers) {
  if (await portFree(port)) {
    note(`${name} not running (start everything with pnpm dev:all)`)
    continue
  }
  const res = await fetch(url, { signal: AbortSignal.timeout(3000) }).catch(() => null)
  if (res?.ok) pass(`${name} answers on ${port}`)
  else {
    const who = portHolders(port)
      .map((h) => `${h.command} pid ${h.pid}`)
      .join(', ')
    bad(
      `port ${port} is taken${who ? ` by ${who}` : ''} but ${url} does not answer`,
      `kill the process, then pnpm dev:all`,
    )
  }
}

console.log(failures ? `\n${red(`${failures} problem(s) found.`)}` : `\n${green('All good.')}`)
process.exit(failures ? 1 : 0)
