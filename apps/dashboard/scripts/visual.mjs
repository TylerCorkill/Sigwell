// `pnpm test:visual`: the dashboard page snapshots (overview, insights), with the browser running in the
// Playwright Docker image (mcr.microsoft.com/playwright:v<version>-noble) so fonts and GPU emulation match
// across machines. The tests and `vite preview` run on the host (Playwright's webServer, with --host); the
// browser connects back through host.docker.internal. Same approach as packages/charts/scripts/visual.mjs.
// Needs .env.e2e.local (Clerk dev keys), like `pnpm e2e`. Without a working Docker: prints a message and exits 0.
// Pass `--update-snapshots` (test:visual:update) to refresh e2e/__screenshots__/.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = pkg.devDependencies['@playwright/test']
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`@playwright/test must be pinned to an exact version, got ${version}`)
  process.exit(1)
}
const image = `mcr.microsoft.com/playwright:v${version}-noble`

if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
  console.log('Docker required for visual snapshots; skipping')
  process.exit(0)
}

// The charts WASM in packages/charts/pkg is a git-ignored build output: rebuild it so the baselines
// never come from a stale renderer.
if (
  spawnSync('pnpm', ['--filter', '@analytics/charts', 'build:wasm'], { stdio: 'inherit' })
    .status !== 0
) {
  process.exit(1)
}

const port = 3101
const name = `sigwell-dashboard-pw-${process.pid}`
const server = spawnSync(
  'docker',
  [
    'run',
    '-d',
    '--rm',
    '--init',
    '--ipc=host',
    '--name',
    name,
    '-p',
    `${port}:${port}`,
    image,
    'npx',
    '-y',
    `playwright@${version}`,
    'run-server',
    '--port',
    String(port),
    '--host',
    '0.0.0.0',
  ],
  { encoding: 'utf8' },
)
if (server.status !== 0) {
  console.error(server.stderr)
  process.exit(1)
}
const cleanup = () => spawnSync('docker', ['stop', name], { stdio: 'ignore' })
process.on('SIGINT', () => {
  cleanup()
  process.exit(130)
})

// give the Playwright server a moment to listen (the webServer build takes longer anyway)
await new Promise((r) => setTimeout(r, 10000))
const update = process.argv.includes('--update-snapshots') ? ['--update-snapshots'] : []
const res = spawnSync(
  'pnpm',
  [
    'exec',
    'playwright',
    'test',
    'overview.spec.ts',
    'insights.spec.ts',
    '--grep',
    'snapshot',
    ...update,
  ],
  {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      DASHBOARD_VISUAL: '1',
      PW_BASE_URL: 'http://host.docker.internal:4173',
      PW_TEST_CONNECT_WS_ENDPOINT: `ws://127.0.0.1:${port}/`,
    },
  },
)
cleanup()
process.exit(res.status ?? 1)
