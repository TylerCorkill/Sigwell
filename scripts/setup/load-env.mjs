#!/usr/bin/env node
// pnpm infra:load-env: writes scripts/load/.env for the preview load test (guide Part 11).
// Owner only. This file holds read-only tokens and is git-ignored; the load scripts read it.
import {
  bold,
  checklist,
  fail,
  getSecret,
  loadSettings,
  ok,
  pause,
  readText,
  repoPath,
  seedWriteKey,
  step,
  writeEnvFile,
} from './lib.mjs'

const { domain, accountId } = loadSettings()
if (!domain || !accountId)
  fail('Run pnpm infra:cloudflare first (it saves the domain and account id).')

console.log(bold('Load test settings'))
checklist('Have these ready:', [
  'The pulse-ae-read token (Account Analytics: Read).',
  'An R2 API token (R2 → Manage API tokens) with Object Read on pulse-events-preview only.',
])
await pause()

step('Write scripts/load/.env')
const r = writeEnvFile(
  repoPath('scripts/load/.env'),
  repoPath('scripts/load/.env.example'),
  {
    LOAD_INGEST_URL: `https://ingest-preview.${domain}`,
    LOAD_WRITE_KEY: seedWriteKey(
      readText(repoPath('tests/e2e/setup/seed-dev.sql')),
      'prj_LOAD0000000000000000000A',
    ),
    CF_ACCOUNT_ID: accountId,
    CF_ANALYTICS_TOKEN: await getSecret({
      label: 'CF_ANALYTICS_TOKEN (pulse-ae-read)',
      envName: 'PULSE_SECRET_CF_ANALYTICS_TOKEN',
    }),
    R2_ACCESS_KEY_ID: await getSecret({
      label: 'R2_ACCESS_KEY_ID',
      envName: 'PULSE_SECRET_R2_ACCESS_KEY_ID',
    }),
    R2_SECRET_ACCESS_KEY: await getSecret({
      label: 'R2_SECRET_ACCESS_KEY',
      envName: 'PULSE_SECRET_R2_SECRET_ACCESS_KEY',
    }),
  },
  { keepFilled: false },
)
ok(`scripts/load/.env (set ${r.changed.join(', ') || 'nothing new'})`)
console.log(
  `\n${bold('Done.')} The run order is in docs/11-setup-guide.md Part 11 and scripts/load/README.md.`,
)
